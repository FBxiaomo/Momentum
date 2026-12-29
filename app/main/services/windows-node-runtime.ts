import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Open } from "unzipper";
import nodeManifest from "../../shared/windows-toolchain.json";
import { emHome } from "../utils/paths";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";

type Arch = "x64" | "arm64";
export interface NodeRuntimePaths { root: string; node: string; npm: string; pathEntries: string[] }
export interface NodeRuntimeStatus {
  status: "ready" | "missing" | "broken";
  source?: "managed" | "system";
  version?: string;
  paths?: NodeRuntimePaths;
  detail?: string;
}
interface PrepareOptions { signal?: AbortSignal; onProgress?: (message: string) => void }
type Runner = (file: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal; timeoutMs?: number }) => Promise<string>;
type Downloader = (url: string, target: string, signal?: AbortSignal) => Promise<void>;
interface NodeServiceOptions {
  arch: Arch;
  dataRoot: string;
  version: string;
  archive: { fileName: string; url: string; sha256: string };
  run: Runner;
  download?: Downloader;
}

function archOf(): Arch | undefined {
  return process.arch === "x64" || process.arch === "arm64" ? process.arch : undefined;
}
export function hasPackageManager(paths: NodeRuntimePaths, name: "npm" | "npx"): boolean {
  return fs.existsSync(path.join(paths.root, name + ".cmd")) && fs.existsSync(path.join(paths.root, "node_modules", "npm", "bin", name + "-cli.js"));
}
function pathsForRoot(root: string): NodeRuntimePaths {
  return { root, node: path.join(root, "node.exe"), npm: path.join(root, "npm.cmd"), pathEntries: [root] };
}
async function sha256File(file: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) { signal?.throwIfAborted(); hash.update(chunk); }
  return hash.digest("hex");
}

const defaultRunner: Runner = (file, args, opts) => new Promise((resolve, reject) => {
  const child = spawn(file, args, { cwd: opts.cwd, env: opts.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stdout.on("data", d => { out += d.toString(); });
  child.stderr.on("data", d => { err += d.toString(); });
  const timer = opts.timeoutMs ? setTimeout(() => child.kill(), opts.timeoutMs) : undefined;
  const abort = () => child.kill();
  opts.signal?.addEventListener("abort", abort, { once: true });
  child.once("error", error => { if (timer) clearTimeout(timer); reject(error); });
  child.once("close", code => {
    if (timer) clearTimeout(timer);
    opts.signal?.removeEventListener("abort", abort);
    if (opts.signal?.aborted) return reject(opts.signal.reason);
    if (code === 0) resolve(out);
    else reject(new Error(err.trim() || `退出码 ${code}`));
  });
});

const defaultDownloader: Downloader = async (url, target, signal) => {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const partial = `${target}.${randomUUID()}.partial`;
  try {
    const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(600_000)]) : AbortSignal.timeout(600_000) });
    if (!response.ok || !response.body) throw new Error(`Node.js 下载失败：HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body as import("node:stream/web").ReadableStream), fs.createWriteStream(partial));
    await fsp.rename(partial, target);
  } finally {
    await fsp.rm(partial, { force: true }).catch(() => {});
  }
};

/** Safe zip extraction into target (no path traversal, no symlinks). */
async function extractZip(archive: string, target: string): Promise<void> {
  const directory = await Open.file(archive);
  for (const entry of directory.files) {
    const normalized = entry.path.replace(/\/$/, "").replaceAll("\\", "/");
    const parts = normalized.split("/");
    const invalid = parts.some(part => !part || part === "." || part === ".." || /[<>:"\\|?*\u0000-\u001f]|[ .]$/.test(part)
      || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
    if (invalid) throw new Error(`非法压缩包路径：${entry.path}`);
    const dest = path.join(target, ...parts);
    const relative = path.relative(target, dest);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`压缩包路径越界：${entry.path}`);
    const type = (entry as unknown as { type?: string }).type;
    if (type === "Directory") { await fsp.mkdir(dest, { recursive: true }); continue; }
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    await pipeline(entry.stream(), fs.createWriteStream(dest, { flags: "wx" }));
  }
}

export class ManagedNodeService {
  private preparing?: { promise: Promise<NodeRuntimePaths>; controller: AbortController; waiters: number };
  private verified?: NodeRuntimePaths;
  constructor(private readonly options: NodeServiceOptions) {}

  paths(): NodeRuntimePaths {
    return pathsForRoot(path.join(this.options.dataRoot, `node-${this.options.version}-${this.options.arch}`));
  }
  reset(): void { this.verified = undefined; }
  cached(): NodeRuntimePaths | undefined {
    return this.verified && fs.existsSync(this.verified.node) && hasPackageManager(this.verified, "npm")
      && hasPackageManager(this.verified, "npx") ? this.verified : undefined;
  }
  private async validate(paths: NodeRuntimePaths, signal?: AbortSignal): Promise<string> {
    for (const file of [paths.node, paths.npm, path.join(paths.root, "npx.cmd"),
      ...["npm", "npx"].map(name => path.join(paths.root, "node_modules", "npm", "bin", name + "-cli.js"))]) {
      if (!fs.existsSync(file)) throw new Error(`缺少 Node 运行文件：${path.basename(file)}`);
    }
    const env = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
    const out = await this.options.run(paths.node, ["-p", "process.version + ':' + process.arch"], { cwd: paths.root, env, signal, timeoutMs: 15_000 });
    const [version, arch] = out.trim().split(":");
    if (version !== `v${this.options.version}` || arch !== this.options.arch) throw new Error(`Node 版本或架构不匹配：${out.trim()}`);
    return version;
  }
  async prepared(): Promise<NodeRuntimePaths | undefined> {
    const cached = this.cached();
    if (cached) return cached;
    const paths = this.paths();
    try {
      await this.validate(paths);
      fs.writeFileSync(path.join(paths.root, ".verified-node"), this.options.version);
      this.verified = paths;
      return paths;
    } catch { return undefined; }
  }
  private async prepare(signal: AbortSignal, onProgress: (message: string) => void): Promise<NodeRuntimePaths> {
    signal.throwIfAborted();
    const ready = await this.prepared();
    if (ready) return ready;
    const dataRoot = this.options.dataRoot;
    const downloads = path.join(dataRoot, "downloads");
    const archivePath = path.join(downloads, this.options.archive.fileName);
    const expected = this.options.archive.sha256;
    onProgress(`正在下载 Node.js ${this.options.version}（约 38 MB）…`);
    const download = this.options.download ?? defaultDownloader;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (await sha256File(archivePath, signal).catch(() => "") !== expected) {
        await fsp.rm(archivePath, { force: true });
        await download(this.options.archive.url, archivePath, signal);
      }
      if (await sha256File(archivePath, signal) === expected) break;
      if (attempt === 1) throw new Error("Node.js 下载校验失败（SHA-256 不匹配）");
    }
    signal.throwIfAborted();
    const target = this.paths();
    const stageParent = path.join(dataRoot, `.node-staging-${randomUUID()}`);
    await fsp.mkdir(stageParent, { recursive: true });
    let published = false;
    try {
      onProgress("正在解压并验证 Node.js…");
      await extractZip(archivePath, stageParent);
      const inner = path.join(stageParent, this.options.archive.fileName.replace(/\.zip$/i, ""));
      const staged: NodeRuntimePaths = pathsForRoot(fs.existsSync(path.join(inner, "node.exe")) ? inner : stageParent);
      await this.validate(staged, signal);
      fs.writeFileSync(path.join(staged.root, ".verified-node"), this.options.version);
      const finalRoot = target.root;
      await fsp.mkdir(path.dirname(finalRoot), { recursive: true });
      signal.throwIfAborted();
      const backup = finalRoot + ".previous-" + randomUUID();
      const replacing = fs.existsSync(finalRoot);
      if (replacing) await fsp.rename(finalRoot, backup);
      try {
        await fsp.rename(staged.root, finalRoot);
      } catch (error) {
        if (replacing) await fsp.rename(backup, finalRoot);
        throw error;
      }
      if (replacing) await fsp.rm(backup, { recursive: true, force: true }).catch(() => {});
      published = true;
      this.verified = pathsForRoot(finalRoot);
      return this.verified;
    } finally {
      if (!published || path.resolve(stageParent) !== path.resolve(path.dirname(target.root))) {
        await fsp.rm(stageParent, { recursive: true, force: true }).catch(() => {});
      }
    }
  }
  async ensure(options: PrepareOptions = {}): Promise<NodeRuntimePaths> {
    options.signal?.throwIfAborted();
    if (this.preparing?.controller.signal.aborted) await this.preparing.promise.catch(() => {});
    options.signal?.throwIfAborted();
    if (!this.preparing) {
      const controller = new AbortController();
      const promise = this.prepare(controller.signal, options.onProgress ?? (() => {})).finally(() => {
        if (this.preparing?.promise === promise) this.preparing = undefined;
      });
      void promise.catch(() => {});
      this.preparing = { promise, controller, waiters: 0 };
    }
    const task = this.preparing;
    task.waiters++;
    const { promise, controller } = task;
    if (!options.signal) return promise;
    return new Promise((resolve, reject) => {
      const onAbort = () => { if (--task.waiters === 0) controller.abort(options.signal!.reason); reject(options.signal!.reason); };
      options.signal!.addEventListener("abort", onAbort, { once: true });
      promise.then(value => { options.signal!.removeEventListener("abort", onAbort); resolve(value); },
        error => { options.signal!.removeEventListener("abort", onAbort); reject(error); });
    });
  }
}

/** Synchronous quick lookup of system node.exe (used on hot command paths; validated async by probeSystemNode). */
function nodeCandidates(env: NodeJS.ProcessEnv): string[] {
  const candidates: string[] = [];
  for (const entry of (env.PATH ?? env.Path ?? "").split(";")) {
    const dir = entry.trim().replace(/^"|"$/g, "");
    if (/^[a-z]:[\\/]/i.test(dir)) candidates.push(path.join(dir, "node.exe"));
  }
  for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"]]) if (base) candidates.push(path.join(base, "nodejs", "node.exe"));
  return [...new Set(candidates)].filter(file => {
    try { return fs.statSync(file).isFile(); } catch { return false; }
  });
}

export function findSystemNodeExecutable(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return nodeCandidates(env)[0];
}

const probes = new Map<string, { at: number; result: Promise<NodeRuntimeStatus> }>();
export async function probeSystemNode(force = false, manager?: "npm" | "npx"): Promise<NodeRuntimeStatus> {
  let failure: NodeRuntimeStatus = { status: "missing" };
  for (const exe of nodeCandidates(process.env)) {
    const paths = pathsForRoot(path.dirname(exe));
    if (manager && !hasPackageManager(paths, manager)) continue;
    const key = exe + ":" + (manager ?? "");
    let probe = probes.get(key);
    if (!probe || force || Date.now() - probe.at > 60_000) {
      const result = (async (): Promise<NodeRuntimeStatus> => {
        const env = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
        env.PATH = [paths.root, env.PATH].filter(Boolean).join(";");
        const opts = { cwd: paths.root, env, timeoutMs: 5000 };
        try {
          const out = await defaultRunner(exe, ["-p", "process.version + ':' + process.arch"], opts);
          const [version, arch] = out.trim().split(":");
          if (!/^v\d+\.\d+\.\d+/.test(version ?? "") || arch !== process.arch) throw new Error("Node 版本或架构无效");
          if (manager) await defaultRunner(exe, [path.join(paths.root, "node_modules", "npm", "bin", manager + "-cli.js"), "--version"], opts);
          return { status: "ready", source: "system", version: version!.slice(1), paths };
        } catch (error) {
          return { status: "broken", source: "system", detail: String(error) };
        }
      })();
      probe = { at: Date.now(), result };
      probes.set(key, probe);
    }
    failure = await probe.result;
    if (failure.status === "ready") break;
  }
  return failure;
}

let managedService: ManagedNodeService | undefined;
function managedNode(): ManagedNodeService {
  const arch = archOf();
  if (!arch) throw new Error(`当前架构不支持托管 Node：${process.arch}`);
  if (!managedService) {
    const archive = nodeManifest.node.archives[arch];
    managedService = new ManagedNodeService({ arch, dataRoot: path.join(emHome(), "runtime-tools", "node"), version: nodeManifest.node.version, archive, run: defaultRunner });
  }
  return managedNodeService();
}
function managedNodeService(): ManagedNodeService { return managedService!; }

export function resetManagedNodeProbe(): void {
  probes.clear();
  managedService?.reset();
}

/** Fast best-effort cached check (no downloads). Used to seed execution contexts immediately. */
export function cachedNodePaths(): NodeRuntimePaths | undefined {
  if (managedService) return managedService.cached();
  return undefined;
}

/** Resolve a usable Node: verified system Node first, else installed managed Node. Never downloads here. */
export async function resolveNodeRuntime(): Promise<NodeRuntimeStatus> {
  const system = await probeSystemNode();
  if (system.status === "ready" && system.paths) return system;
  const service = managedNode();
  const managed = await service.prepared();
  if (managed) {
    return { status: "ready", source: "managed", version: nodeManifest.node.version, paths: managed };
  }
  return { status: "missing" };
}

/** Ensure Node exists: reuse system Node when available; otherwise download and verify managed Node. */
export async function ensureNodeRuntime(options: PrepareOptions = {}, manager?: "npm" | "npx"): Promise<NodeRuntimePaths> {
  options.signal?.throwIfAborted();
  const system = await probeSystemNode(false, manager);
  options.signal?.throwIfAborted();
  if (system.status === "ready" && system.paths) return system.paths;
  const service = managedNode();
  const cached = await service.prepared();
  if (cached) return cached;
  return service.ensure(options);
}

export function probeSyncSystemNodeVersion(exe: string): string | undefined {
  try {
    const r = spawnSync(exe, ["--version"], { encoding: "utf8", timeout: 3000, windowsHide: true });
    return r.status === 0 ? r.stdout.trim() : undefined;
  } catch { return undefined; }
}
