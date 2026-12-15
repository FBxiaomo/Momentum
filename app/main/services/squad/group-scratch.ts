import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { GroupDirectory } from "./group-workspace";

const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const identity = async (file: string) => {
  const stat = await lstat(file, { bigint: true });
  return { stat, key: [stat.dev, stat.ino, stat.birthtimeNs].join("/") };
};

// 首次写入时才创建。回收仅限通过本回合 write 创建、身份及内容未变的直接子文件。
// 其他来源的文件、用户改动和符号链接一律保留，绝不递归删除项目目录。
export class GroupScratch {
  readonly name = ".squad-check-" + randomUUID();
  readonly instructions = " Avoid creating files just to verify. If a temporary probe is essential, use write to create it " +
    "directly in " + this.name + "/. Unchanged probes are removed after this turn. Never store deliverables there.";
  private readonly root: string;
  private key?: string;
  private files = new Map<string, { key: string; hash: string; bytes: number }>();

  constructor(private readonly directory: GroupDirectory) {
    this.root = path.join(directory.workspace.path, this.name);
  }

  async write<T>(args: Record<string, unknown>, execute: () => Promise<T>) {
    const { path: file, content } = args;
    if (typeof file !== "string" || typeof content !== "string" || path.relative(this.root, path.dirname(file))) return execute();
    this.directory.check();
    if (!this.key) {
      await mkdir(this.root, { mode: 0o700 });
      this.key = (await identity(this.root)).key;
    }
    if (!await this.owned()) throw Error("Temporary folder changed.");
    const prior = await identity(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (prior && !await this.unchanged(file, prior)) throw Error("Temporary file already exists or has changed.");
    const result = await execute();
    const { key, stat } = await identity(file);
    if (stat.isFile()) this.files.set(file, { key, hash: digest(content), bytes: Buffer.byteLength(content) });
    return result;
  }

  private async owned() {
    this.directory.check();
    const { stat, key } = await identity(this.root);
    return stat.isDirectory() && this.key === key;
  }

  private async unchanged(file: string, { key, stat }: Awaited<ReturnType<typeof identity>>) {
    const record = this.files.get(file);
    if (!record || !stat.isFile() || key !== record.key || stat.nlink !== 1n || stat.size !== BigInt(record.bytes)) return false;
    if (digest(await readFile(file)) !== record.hash || !await this.owned()) return false;
    const current = await identity(file);
    return current.key === key && current.stat.mtimeNs === stat.mtimeNs && current.stat.nlink === 1n;
  }

  async cleanup() {
    if (!this.key) return;
    for (const file of this.files.keys()) {
      try {
        if (!await this.owned()) return;
        if (await this.unchanged(file, await identity(file))) await unlink(file);
      } catch { /* 已移动、改写或无法确认归属时保留现场。 */ }
    }
    try {
      if (await this.owned()) await rmdir(this.root);
    } catch { /* 非空目录由用户保留。 */ }
  }
}
