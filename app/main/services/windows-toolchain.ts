import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { getResourcesDir } from "../utils/paths";
import { mergeWindowsPath, normalizeWindowsPath } from "./permission/env-sanitizer";
import { cachedNodePaths, ensureNodeRuntime, findSystemNodeExecutable, resolveNodeRuntime } from "./windows-node-runtime";
import { cachedGitCli, ensureGitCli } from "./windows-runtime";
import type { ExecutionContext } from "./permission/execution-context";

export interface ResolvedWindowsToolchain {
  /** Root directory kept for legacy single-root consumers (managed node or legacy bundled toolchain). */
  root: string;
  node: string;
  npm: string;
  npmCli: string;
  /** Absolute path to git.exe, or empty string when no Git is installed yet. */
  git: string;
  pathEntries: string[];
  /** Directories granted read-only in MXC (Git install root, Node dir, managed roots). */
  readRoots?: string[];
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

export function windowsToolchainAt(root: string) {
  const nodeDir = path.join(root, "node");
  const gitDir = path.join(root, "git", "cmd");
  return {
    root,
    node: path.join(nodeDir, "node.exe"),
    npm: path.join(nodeDir, "npm.cmd"),
    npmCli: path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    git: path.join(gitDir, "git.exe"),
    pathEntries: [nodeDir, gitDir],
  };
}

function bundledToolchainRoot(workspaceRealPath?: string): string | undefined {
  if (process.platform !== "win32" || !app) return undefined;
  const root = app.isPackaged ? path.join(getResourcesDir(), "windows-toolchain")
    : path.resolve(getResourcesDir(), "..", "temp", "runtime-resources", "windows", process.arch, "toolchain");
  const tools = windowsToolchainAt(root);
  if (!fs.existsSync(tools.node) || !fs.existsSync(tools.git)) return undefined;
  if (!app.isPackaged) {
    // A beforePack build inside the writable project cannot be a trusted tool root.
    if (!fs.existsSync(path.join(root, "manifest.json"))) return undefined;
    if (workspaceRealPath) {
      try {
        if (isInside(fs.realpathSync.native(workspaceRealPath), fs.realpathSync.native(root))) return undefined;
      } catch { return undefined; }
    }
  }
  return root;
}

function gitFromPaths(envPath: string | undefined): string | undefined {
  for (const entry of (envPath ?? "").split(";")) {
    const dir = entry.trim().replace(/^"|"$/g, "");
    if (!/^[a-z]:[\\/]/i.test(dir)) continue;
    const base = path.basename(dir).toLowerCase();
    if (base === "cmd" || base === "bin") {
      const candidate = path.join(dir, "git.exe");
      try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* next */ }
    }
  }
  return undefined;
}

/**
 * Non-blocking toolchain resolution used by hot command paths.
 * Prefers legacy bundled toolchain, then system node/git, then verified managed node.
 * Never downloads here (downloads happen only for explicit tool requests).
 */
export function bundledWindowsToolchain(workspaceRealPath?: string, env: NodeJS.ProcessEnv = process.env): ResolvedWindowsToolchain | undefined {
  if (process.platform !== "win32") return undefined;
  const bundledRoot = bundledToolchainRoot(workspaceRealPath);
  if (bundledRoot) {
    const bundled = windowsToolchainAt(bundledRoot);
    return { ...bundled, readRoots: [bundledRoot] };
  }
  const system = findSystemNodeExecutable(env);
  const managedNode = system ? undefined : cachedNodePaths();
  const nodeDir = managedNode ? path.dirname(managedNode.node) : undefined;
  const systemNode = nodeDir ? undefined : system;
  const resolvedNodeDir = nodeDir ?? (systemNode ? path.dirname(systemNode) : undefined);

  const gitExe = cachedGitCli() ?? gitFromPaths(env.PATH ?? env.Path);
  const gitCmdDir = gitExe ? path.dirname(gitExe) : undefined;
  const gitRoot = gitCmdDir && /^(cmd|bin)$/i.test(path.basename(gitCmdDir)) ? path.dirname(gitCmdDir) : gitCmdDir;

  if (!resolvedNodeDir && !gitExe) return undefined;
  const primaryRoot = resolvedNodeDir ?? gitRoot ?? path.dirname(gitExe!);
  return {
    root: primaryRoot,
    node: resolvedNodeDir ? path.join(resolvedNodeDir, "node.exe") : "",
    npm: resolvedNodeDir ? path.join(resolvedNodeDir, "npm.cmd") : "",
    npmCli: resolvedNodeDir ? path.join(resolvedNodeDir, "node_modules", "npm", "bin", "npm-cli.js") : "",
    git: gitExe ?? "",
    pathEntries: [...(resolvedNodeDir ? [resolvedNodeDir] : []), ...(gitCmdDir ? [gitCmdDir] : [])],
    readRoots: [...(gitRoot ? [gitRoot] : []), ...(resolvedNodeDir ? [resolvedNodeDir] : [])],
  };
}

export function windowsToolchainEnvironment(env: NodeJS.ProcessEnv, tools = bundledWindowsToolchain()): NodeJS.ProcessEnv {
  const result = normalizeWindowsPath(env);
  if (tools) {
    for (const name of Object.keys(result)) {
      if (name.toUpperCase() === "GIT_EXEC_PATH") delete result[name];
    }
  }
  result.PATH = mergeWindowsPath(...(tools?.pathEntries ?? []), result.PATH);
  return result;
}

/** Async resolution that downloads managed Node if neither system nor managed Node is ready. */
export async function ensureNodeForWorkspace(): Promise<void> {
  if (process.platform !== "win32") return;
  if (bundledToolchainRoot()) return; // Legacy full bundle / dev staged toolchain already present.
  await resolveNodeRuntime();
}

export async function ensureGitBinary(signal?: AbortSignal, onProgress?: (message: string) => void): Promise<string | undefined> {
  if (process.platform !== "win32") return undefined;
  const root = bundledToolchainRoot();
  if (root) return windowsToolchainAt(root).git;
  return ensureGitCli({ signal, onProgress });
}

export type ToolRequest = { git?: boolean; node?: "node" | "npm" | "npx" };
/** Recognize direct invocations only. Never replay a script to repair a missing dependency. */
export function requestedWindowsTools(command: string, argv?: readonly string[]): ToolRequest {
  const request: ToolRequest = {};
  const add = (word: string) => {
    const name = word.toLowerCase().replace(/\.(exe|cmd|ps1)$/, "");
    if (name === "git") request.git = true;
    if (name === "npm" || name === "npx" || (name === "node" && !request.node)) request.node = name;
  };
  if (argv) { add(argv[0] ?? ""); return request; }
  let head = true, call = false;
  for (const [word] of command.matchAll(/#[^\r\n]*|"(?:`.|[^"])*"|'(?:''|[^'])*'|[;&|\r\n{}()]|[^\s;&|{}()'"]+/g)) {
    if (word.startsWith("#")) continue;
    if (/^[;&|\r\n{}()]$/.test(word)) { head = true; call = word === "&"; continue; }
    if (head && (call || !/^['"]/.test(word))) add(word.replace(/^['"]|['"]$/g, ""));
    call = false;
    head = word === "=";
  }
  return request;
}

export async function ensureMxcWindowsTools(context: ExecutionContext, signal: AbortSignal | undefined,
  request: ToolRequest, onProgress?: (message: string) => void): Promise<ExecutionContext> {
  if (!request.git && !request.node) return context;
  signal?.throwIfAborted();
  const roots = new Set(context.windowsToolchainRoots ?? []);
  const prepend: string[] = [];
  const legacy = bundledToolchainRoot(context.workspaceRealPath);
  if (legacy) return context;
  if (request.git) {
    const git = await ensureGitCli({ signal, onProgress });
    const dir = path.dirname(git);
    prepend.push(dir);
    roots.add(path.dirname(dir));
  }
  if (request.node) {
    const manager = request.node === "node" ? undefined : request.node;
    const paths = await ensureNodeRuntime({ signal, onProgress }, manager);
    prepend.push(paths.root);
    roots.add(paths.root);
  }
  signal?.throwIfAborted();
  const environment = normalizeWindowsPath(context.environment);
  environment.PATH = mergeWindowsPath(...prepend, environment.PATH);
  return { ...context, environment, windowsToolchainRoots: [...roots] };
}
