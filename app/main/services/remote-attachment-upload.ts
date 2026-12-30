import { z } from "zod";

export const ATTACHMENT_CHUNKS_CAPABILITY = "attachment-chunks";
export const UPLOAD_TOTAL_BYTES = 15 * 1024 * 1024;
// 3 的整倍数，完整分块可以直接连接为同一文件的标准 Base64。
export const UPLOAD_PART_BYTES = 384 * 1024;
const UPLOAD_IDLE_MS = 60_000;
const UPLOAD_LIFETIME_MS = 10 * 60_000;

const descriptor = z.object({
  name: z.string().min(1).max(255),
  mimeType: z.string().min(1).max(120),
  kind: z.enum(["image", "doc"]),
  size: z.number().int().positive().max(UPLOAD_TOTAL_BYTES),
}).strict();
const uploadId = z.string().uuid();
const part = z.object({
  uploadId,
  file: z.number().int().min(0).max(9),
  offset: z.number().int().min(0).max(UPLOAD_TOTAL_BYTES),
  data: z.string().min(1).max(UPLOAD_PART_BYTES / 3 * 4),
  files: z.array(descriptor).min(1).max(10).optional(),
}).strict();

interface Owner {
  deviceId: string;
  connectionId: string;
  projectId: string;
  root: string;
  sessionId?: string;
}
interface Batch {
  owner: Owner;
  id: string;
  expires: number;
  files: Array<z.infer<typeof descriptor> & { parts: string[] }>;
  file: number;
  offset: number;
}

function invalid(): never {
  throw Object.assign(new Error("附件传输已中断或过期，请重新发送"), { code: "INVALID_UPLOAD" });
}

export function unsupportedUpload(): never {
  throw Object.assign(new Error("请使用已授权的 App，并更新电脑端以发送大附件"), { code: "UNSUPPORTED_UPLOAD" });
}

function matches(batch: Batch, owner: Owner, id: unknown): boolean {
  const bound = batch.owner;
  return batch.id === id && bound.deviceId === owner.deviceId && bound.connectionId === owner.connectionId &&
    bound.projectId === owner.projectId && bound.root === owner.root && bound.sessionId === owner.sessionId;
}

/** 每条已配对连接只持有一个未提交的批次。不落盘、不加入回执缓存，只有 session.send 可取走一次。 */
export class RemoteUploadInbox {
  private staged?: Batch;
  private timer?: NodeJS.Timeout;

  clear(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.staged = undefined;
  }

  private getActive(): Batch | undefined {
    if (this.staged && Date.now() >= this.staged.expires) this.clear();
    return this.staged;
  }

  append(owner: Owner, raw: unknown) {
    const input = part.safeParse(raw);
    if (!input.success) invalid();
    const { files, file, offset, data, uploadId: id } = input.data;
    let batch = this.getActive();
    if (files) {
      if (file !== 0 || offset !== 0 || batch?.id === id) invalid();
      if (files.reduce((sum, item) => sum + item.size, 0) > UPLOAD_TOTAL_BYTES) {
        throw Object.assign(new Error("单次发送的附件总量不能超过 15 MB"), { code: "ATTACHMENT_TOO_LARGE" });
      }
      batch = { id, owner: { ...owner }, expires: Date.now() + UPLOAD_LIFETIME_MS,
        files: files.map(item => ({ ...item, parts: [] })), file: 0, offset: 0 };
    }
    if (!batch || !matches(batch, owner, id) || batch.file !== file || batch.offset !== offset) invalid();
    const item = batch.files[file];
    if (!item) invalid();
    const count = Math.min(UPLOAD_PART_BYTES, item.size - offset);
    if (count <= 0 || data.length !== Math.ceil(count / 3) * 4) invalid();
    const bytes = Buffer.from(data, "base64");
    if (bytes.length !== count || bytes.toString("base64") !== data) invalid();
    // 检查完有效性再替换旧批次。新发送不会复用此前被取消的部分内容。
    this.staged = batch;
    item.parts.push(data);
    const nextOffset = offset + count;
    if (nextOffset === item.size) {
      batch.file++;
      batch.offset = 0;
    } else batch.offset = nextOffset;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.clear(), Math.min(UPLOAD_IDLE_MS, Math.max(0, batch.expires - Date.now())));
    this.timer.unref();
    return { uploadId: id, file, nextOffset, complete: batch.file === batch.files.length };
  }

  cancel(owner: Owner, id: unknown): void {
    if (this.staged && matches(this.staged, owner, id)) this.clear();
  }

  take(owner: Owner, id: unknown) {
    const batch = this.getActive();
    if (!batch || !matches(batch, owner, id) || batch.file !== batch.files.length) invalid();
    this.clear();
    return batch.files.map(({ name, mimeType, kind, parts }) => ({ name, mimeType, kind, data: parts.join("") }));
  }
}
