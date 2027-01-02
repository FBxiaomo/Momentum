import { createHash, createPublicKey, randomUUID, verify } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  isUiPatchPath, parseUiPatchEnvelope, parseUiPatchManifest, UI_PATCH_MANIFEST_LIMIT, type UiPatchFile,
} from "../../shared/ui-patch-manifest";

interface StoreOptions {
  dir: string;
  builtinDir: string;
  baseVersion: string;
  channel: "stable" | "rc";
  publicKey: string;
}
export interface UiPatchBundle {
  revision: number;
  dir: string;
  files: UiPatchFile[];
}
type FetchBlob = (sha256: string, size: number) => Promise<Uint8Array>;
const folder = /^bundle-[a-f0-9-]{36}$/;
const slot = z.strictObject({ revision: z.int().positive(), name: z.string().regex(folder) });
type Slot = z.infer<typeof slot>;
// highest 不随回退降低。只有完成健康检查的版本才能出现在 current/previous。
const stateSchema = z.strictObject({
  highest: z.int().nonnegative(), current: slot.nullable(), previous: slot.nullable(),
  pending: slot.nullable(), trial: z.boolean(),
}).refine(s => (!s.trial || s.pending) && (!s.pending || s.pending.revision === s.highest)
  && (!s.current || s.current.revision <= s.highest && (!s.pending || s.current.revision < s.highest))
  && (!s.previous || s.current && s.previous.revision < s.current.revision));
type State = z.infer<typeof stateSchema>;
const writeOptions = { flag: "wx", mode: 0o600, flush: true };
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function directory(dir: string) {
  if (!(await fs.lstat(dir)).isDirectory()) throw Error("Invalid UI patch directory");
}

async function readText(file: string, max: number) {
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > max) throw Error("Invalid UI patch metadata");
  return fs.readFile(file, "utf8");
}

export async function readUiPatchFile(dir: string, item: UiPatchFile): Promise<Buffer> {
  if (!isUiPatchPath(item.path)) throw Error("Invalid UI patch path");
  await directory(dir);
  const segments = item.path.split("/");
  const name = segments.pop()!;
  for (const segment of segments) {
    dir = path.join(dir, segment);
    await directory(dir);
  }
  const file = path.join(dir, name);
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size !== item.size) throw Error("Invalid UI patch resource");
  const bytes = await fs.readFile(file);
  if (bytes.length !== item.size || digest(bytes) !== item.sha256) throw Error("UI patch resource checksum mismatch");
  return bytes;
}

// 失败时等本批次全部停止再清理目录，避免在途写入重新创建残留文件。
async function inBatches<T>(items: T[], work: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 6) {
    const results = await Promise.allSettled(items.slice(i, i + 6).map(work));
    const failure = results.find(r => r.status === "rejected");
    if (failure) throw failure.reason;
  }
}

/** 每次下载写入独立目录。所有文件落盘后原子替换状态文件，异常退出不会覆盖可用版本。 */
export class UiPatchStore {
  private readonly root: string;
  private tail = Promise.resolve();
  private cold = true;
  private commitEpoch = 0;

  constructor(private readonly options: StoreOptions) {
    const scope = digest(Buffer.from(JSON.stringify([options.baseVersion, options.channel, options.publicKey])));
    this.root = path.join(options.dir, scope);
  }

  private serial<T>(work: (state: State) => Promise<T>): Promise<T> {
    const next = this.tail.then(async () => {
      await fs.mkdir(this.options.dir, { recursive: true, mode: 0o700 });
      await directory(this.options.dir);
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      await directory(this.root);
      let state: State;
      try {
        state = stateSchema.parse(JSON.parse(await readText(path.join(this.root, "state.json"), 4096)));
      } catch (error) {
        // 损坏的记录不能当成新安装，否则会丢掉防重放的修订号。
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        state = { highest: 0, current: null, previous: null, pending: null, trial: false };
      }
      return work(state);
    });
    this.tail = next.then(() => {}, () => {});
    return next;
  }

  private async save(state: State, commitEpoch?: number): Promise<void | false> {
    const temp = path.join(this.root, randomUUID() + ".tmp");
    await fs.writeFile(temp, JSON.stringify(stateSchema.parse(state)), writeOptions);
    // 最后一次异步写入期间也可能有新窗口或退出事件。保留原有 trial 供冷启动恢复。
    if (commitEpoch !== undefined && commitEpoch !== this.commitEpoch) {
      await fs.unlink(temp);
      return false;
    }
    await fs.rename(temp, path.join(this.root, "state.json"));
  }

  private authenticate(text: string) {
    const { payload, signature } = parseUiPatchEnvelope(text);
    const key = createPublicKey({ key: Buffer.from(this.options.publicKey, "base64"), format: "der", type: "spki" });
    const raw = Buffer.from(signature, "base64");
    if (key.asymmetricKeyType !== "ed25519" || raw.toString("base64") !== signature
      || !verify(null, Buffer.from(payload), key, raw)) throw Error("Invalid UI patch signature");
    const manifest = parseUiPatchManifest(payload);
    if (manifest.baseVersion !== this.options.baseVersion || manifest.channel !== this.options.channel) {
      throw Error("Incompatible UI patch");
    }
    return manifest;
  }

  private async bundle(ref: Slot, verifyFiles = true): Promise<UiPatchBundle> {
    const dir = path.join(this.root, ref.name);
    await directory(dir);
    const { revision, files } = this.authenticate(await readText(path.join(dir, ".manifest"), UI_PATCH_MANIFEST_LIMIT));
    if (revision !== ref.revision) throw Error("UI patch revision mismatch");
    if (verifyFiles) await inBatches(files, async item => { await readUiPatchFile(dir, item); });
    return { revision, dir, files };
  }

  restore(): Promise<UiPatchBundle | null> {
    return this.serial(async state => {
      const original = state.current;
      const interrupted = state.trial;
      if (interrupted) {
        state.pending = null;
        state.trial = false;
      }
      let active: UiPatchBundle | null = null;
      while (state.current) {
        try {
          active = await this.bundle(state.current);
          break;
        } catch {
          state.current = state.previous;
          state.previous = null;
        }
      }
      if (interrupted || original !== state.current) await this.save(state);
      // 仅在冷启动清理。运行中其他窗口仍可能引用旧版本的懒加载资源。
      if (!this.cold) return active;
      this.cold = false;
      const keep = new Set([state.current?.name, state.previous?.name, state.pending?.name]);
      for (const name of await fs.readdir(this.root)) {
        if ((folder.test(name) && !keep.has(name)) || /^[a-f0-9-]{36}\.tmp$/.test(name)) {
          await fs.rm(path.join(this.root, name), { recursive: true, force: true }).catch(error =>
            console.warn("[ui-patch] 暂时无法清理旧补丁", error));
        }
      }
      return active;
    });
  }

  staged(): Promise<UiPatchBundle | null> {
    return this.serial(async state => {
      if (state.trial || !state.pending) return null;
      // 离线只使用签名和资源均完好的候选版。损坏时保留同修订号联网重下的机会。
      return this.bundle(state.pending).catch(() => null);
    });
  }

  stage(text: string, fetchBlob: FetchBlob): Promise<UiPatchBundle | null> {
    return this.serial(async state => {
      const { revision, files } = this.authenticate(text);
      if (state.trial || revision < state.highest || (revision === state.highest && !state.pending)) return null;
      if (revision === state.pending?.revision) {
        const candidate = await this.bundle(state.pending).catch(() => null);
        if (candidate) return candidate;
      }
      const ref = { revision, name: "bundle-" + randomUUID() };
      const dir = path.join(this.root, ref.name);
      await fs.mkdir(dir, { mode: 0o700 });
      try {
        const current = state.current ? await this.bundle(state.current, false).catch(() => null) : null;
        const cached = new Map(current?.files.map(item => [item.sha256, item]));
        // 即使上一版已通过验证，复制时也重新校验字节。相同内容只请求一次。
        const groups = new Map<string, UiPatchFile[]>();
        for (const item of files) {
          const group = groups.get(item.sha256);
          if (group) group.push(item);
          else groups.set(item.sha256, [item]);
        }
        await inBatches([...groups.values()], async group => {
          const first = group[0]!;
          const match = cached.get(first.sha256);
          let bytes: Uint8Array | null = current && match && match.size === first.size
            ? await readUiPatchFile(current.dir, match).catch(() => null) : null;
          for (const item of group) {
            if (bytes) break;
            bytes = await readUiPatchFile(this.options.builtinDir, item).catch(() => null);
          }
          if (!bytes) {
            bytes = await fetchBlob(first.sha256, first.size);
            if (bytes.byteLength !== first.size || digest(bytes) !== first.sha256) throw Error("UI patch download mismatch");
          }
          for (const item of group) {
            const file = path.join(dir, item.path);
            await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
            await fs.writeFile(file, bytes, writeOptions);
          }
        });
        await fs.writeFile(path.join(dir, ".manifest"), text, writeOptions);
        await this.save({ ...state, highest: revision, pending: ref });
        return { revision, dir, files };
      } catch (error) {
        await fs.rm(dir, { recursive: true, force: true });
        throw error;
      }
    });
  }

  begin(revision: number): Promise<void> {
    return this.serial(async state => {
      if (state.trial || state.pending?.revision !== revision) throw Error("No staged UI patch");
      await this.bundle(state.pending);
      await this.save({ ...state, trial: true });
    });
  }

  cancel(revision: number): Promise<void> {
    return this.serial(async state => {
      if (state.trial && state.pending?.revision === revision) await this.save({ ...state, trial: false });
    });
  }

  interruptCommit() {
    this.commitEpoch++;
  }

  commit(revision: number): Promise<void | false> {
    const epoch = this.commitEpoch;
    return this.serial(async state => {
      if (!state.trial || state.pending?.revision !== revision) throw Error("No UI patch trial");
      await this.bundle(state.pending);
      return this.save({ ...state, current: state.pending, previous: state.current, pending: null, trial: false }, epoch);
    });
  }

  reject(revision: number): Promise<void> {
    return this.serial(async state => {
      if (state.pending?.revision === revision) await this.save({ ...state, pending: null, trial: false });
      else if (state.current?.revision === revision) await this.save({ ...state, current: state.previous, previous: null });
    });
  }
}
