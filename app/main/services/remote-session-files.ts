import { createHash, randomUUID } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { marked } from "marked";
import { remoteFileReadSchema, type RemoteSessionFile, type RemoteSessionFileChunk } from "../../shared/remote-protocol";
import { emHome, resolveHome } from "../utils/paths";
import { protectedCredentialPaths, pathHitsAny } from "./permission/access-policy";
import { isSensitiveFile } from "./permission/auto-review-risk";
import { getSessionMessages } from "./session-service";
import { mobileUploadName } from "./upload-cache";

type Message = Awaited<ReturnType<typeof getSessionMessages>>[number];
type Owner = { projectId: string; sessionId: string; root: string };
type Source = { metadata: RemoteSessionFile; file?: string; upload?: boolean; embedded?: string };
type Download = {
  revision: string; offset: number; bytes: Buffer; owner: Owner; connection: string;
  metadata: RemoteSessionFile; check: () => void; timer?: NodeJS.Timeout; unwatch?: () => void;
};
const MAX_BYTES = 15 * 1024 * 1024; // 与 App 上传同一预算。
const CHUNK_BYTES = 384 * 1024;
const PREVIEW_LIMIT = 128 * 1024; // 仅利用消息已有的小图，快照不读取路径所指文件。
const types: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
  pdf: "application/pdf", doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  md: "text/markdown", markdown: "text/markdown", csv: "text/csv", json: "application/json",
};
const textExtensions = new Set("txt mdx log tsv xml yaml yml toml html htm css less scss js mjs cjs ts jsx tsx vue svelte kt kts java py go c h cpp hpp rs sql swift dart sh rb php".split(" "));
const blocked = /(?:^|[.\s_/-])(?:secrets?|credentials?|passwords?|passphrase|auth|oauth|accounts?|tokens?|api[-_ ]?keys?|private[-_ ]?keys?|env(?:ironment)?|access[-_ ]?keys?|id_rsa|id_dsa|id_ecdsa|id_ed25519|sessions?|settings|config|cookies?|keychains?|appdata|node_modules)(?:$|[.\s_/-])|密[钥码]|凭据|令牌/i;
const badText = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|(?:api[-_ ]?key|access[-_ ]?token|refresh[-_ ]?token|password|client[-_ ]?secret|sharedSecret)["']?\s*[:=]\s*["']?[^\s"',}]{4,}|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{20,}|Bearer\s+[A-Za-z0-9._~-]{12,})/i;
const denied = () => Object.assign(new Error("文件不在当前会话可访问范围内，或已移除"), { code: "FILE_UNAVAILABLE" });
const tooLarge = () => Object.assign(new Error("文件超过 15 MB，请在电脑上查看"), { code: "FILE_TOO_LARGE" });

function mime(name: string) {
  const ext = path.extname(name).slice(1).toLowerCase();
  return Object.hasOwn(types, ext) ? types[ext] : textExtensions.has(ext) ? "text/plain" : undefined;
}
function safeName(name: string) {
  return !!name && name.length <= 255 && !name.startsWith(".") && name.trim() === name &&
    !/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(name) && !name.endsWith(".") &&
    !/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(name) && !blocked.test(name) && !isSensitiveFile(name);
}

/** 只接受当前平台的本机路径。剥离编辑器行列号，保留文件名中的转义空格。 */
export function localTarget(raw: string): string | undefined {
  if (!raw || raw.length > 2048) return;
  // file: 仅允许本机空 authority 的文件目标，不让客户端打开系统 URI。
  if (/^file:\/\/\/(?!\/)/i.test(raw)) raw = raw.substring("file://".length);
  else if (/^file:/i.test(raw)) return;
  let file: string;
  try {
    file = decodeURIComponent(raw.split("#", 1)[0]).replace(/:(?:\d+)(?::\d+)?$/, "");
  } catch { return; }
  if (!file || /[?*"<>\x00-\x1f\x7f]/.test(file)) return;
  file = file.replaceAll("\\", "/");
  if (file.startsWith("//") || file.split("/").includes("..")) return;
  if (process.platform === "win32" && /^\/[a-z]:\//i.test(file)) file = file.slice(1);
  if (file.slice(/^[a-z]:\//i.test(file) ? 2 : 0).includes(":")) return;
  if (process.platform === "win32" ? file.startsWith("/") : /^[a-z]:\//i.test(file)) return;
  return file;
}

function within(root: string, candidate: string) {
  const rel = path.relative(root, candidate);
  return !!rel && !path.isAbsolute(rel) && rel.split(path.sep).every(safeName);
}

/** 标识只用于定位消息。读取时必须重新解析该会话的可见消息，不信任手机传入的路径。 */
function fileId(owner: Owner, entry: string, key: string) {
  return Buffer.from(entry).toString("base64url") + "." +
    createHash("sha256").update(JSON.stringify([owner.projectId, owner.sessionId, entry, key])).digest("base64url");
}

function linkedFile(owner: Owner, entry: string, raw: string, inline: boolean, attachment: boolean): Source | undefined {
  const target = attachment ? raw : localTarget(raw);
  if (!target || target.startsWith("\\\\") || target.startsWith("//") || /[\x00-\x1f]/.test(target)) return;
  const root = path.resolve(resolveHome(owner.root));
  const file = path.resolve(root, target);
  const leaf = path.basename(file);
  const upload = path.dirname(file) === path.join(emHome(), "uploads");
  let name = leaf;
  if (upload) {
    const bound = mobileUploadName(leaf, owner.projectId, owner.sessionId);
    if (!bound || !safeName(bound) || !safeName(leaf)) return;
    name = bound;
  } else if (attachment || !within(root, file)) return;
  const type = mime(name);
  if (!type || mime(leaf) !== type) return;
  return {
    metadata: {
      id: fileId(owner, entry, (attachment ? "attachment:" : "link:") + raw),
      name, mime: type,
      ...(attachment ? { attachment: leaf } : { target: raw }),
      ...(inline && type.startsWith("image/") ? { inline: true } : {}),
    }, file, upload,
  };
}

function detectImage(data: string) {
  if (data.startsWith("iVBORw0KGgo")) return "png";
  if (data.startsWith("/9j/")) return "jpg";
  if (data.startsWith("R0lGOD")) return "gif";
  if (data.startsWith("UklGR") && Buffer.from(data.slice(0, 16), "base64").toString("ascii", 8, 12) === "WEBP") return "webp";
  return;
}

const marker = /^\[(Image|File)\s+#\d+:\s*([^\r\n\]]{1,2048})\][ \t]*$/gm;
type ContentBlock = { type?: string; name?: string; text?: string; data?: string };
type MessageData = {
  content?: unknown; customType?: unknown; toolName?: string; isError?: boolean; generatedImagePath?: unknown;
  details?: { attachments?: { name: string; kind: string }[] };
};

function generated(owner: Owner, entry: string, name?: string) {
  if (!name || !safeName(name)) return;
  const type = mime(name);
  if (!type?.startsWith("image/")) return;
  return { id: fileId(owner, entry, "generated:" + name), name, mime: type, inline: true };
}

function sources(owner: Owner, entry: Message): Source[] {
  if (!entry.uuid || entry.session_id !== owner.sessionId) return [];
  const message = entry.message as MessageData | null;
  if (message?.customType) return [];
  if (entry.type === "toolResult") {
    // 仅重新打开当前分支中由图片工具真实产出的文件，不接收手机指定路径。
    if (message?.toolName !== "generate_image" || message.isError || typeof message.generatedImagePath !== "string") return [];
    const source = linkedFile(owner, entry.uuid, message.generatedImagePath, true, false);
    const metadata = generated(owner, entry.uuid, source?.metadata.name);
    return source && !source.upload && metadata ? [{ ...source, metadata }] : [];
  }
  if (entry.type !== "user" && entry.type !== "assistant") return [];
  const content = message?.content;
  const blocks: ContentBlock[] = Array.isArray(content) ? content : [];
  const text = typeof content === "string" ? content :
    blocks.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("\n");
  const items: Source[] = [];
  const images: (Source | undefined)[] = [];
  const user = entry.type === "user";
  if (user) {
    // 仅已由桌面登记归属的附件标记。手动写入的标记、正文里的链接均不构成授权。
    let count = 0;
    for (const match of text.matchAll(marker)) {
      const source = linkedFile(owner, entry.uuid, match[2].trim(), false, true);
      if (source && !(entry.image_stripped && match[1] === "Image")) items.push(source);
      if (match[1] === "Image") images.push(source);
      if (++count === 10) break;
    }
  }
  const declared = message?.details?.attachments;
  const names = user && Array.isArray(declared) ? declared.filter(x => x?.kind === "image") : [];
  let n = 0;
  for (const block of blocks) {
    if (entry.image_stripped) continue;
    if (!user && block?.type === "generatedImage") {
      const metadata = generated(owner, entry.uuid, block.name);
      if (metadata) items.push({ metadata });
      continue;
    }
    if (block?.type !== "image" || typeof block.data !== "string") continue;
    const index = n++;
    const ext = detectImage(block.data);
    if (!ext) continue;
    const original = images[index];
    if (original && original.metadata.mime === types[ext]) {
      original.embedded = block.data; // 缩略图沿用现有像素；点按再从已登记副本下载原文件。
      continue;
    }
    const alias = names[index]?.name;
    const name = alias && safeName(alias) && mime(alias) === types[ext] ? alias : `图片-${index + 1}.${ext}`;
    items.push({
      metadata: { id: fileId(owner, entry.uuid, "image:" + index), name, mime: types[ext],
        ...(user ? { attachment: name } : { inline: true }) },
      embedded: block.data,
    });
  }
  if (user || text.length > 140_000 || !text.includes("[")) return items;
  const unique = new Set<string>();
  try {
    // 兼容桌面回复中未用尖括号包围的带空格路径，同时排除代码片段、代码围栏和普通正文。
    const markdown = text.replace(/\]\(([^<>\n()]{1,2048})\)/g, (raw, value: string) =>
      value.includes(" ") && !/\s+["']/.test(value) ? `](<${value}>)` : raw);
    marked.walkTokens(marked.lexer(markdown), token => {
      if ((token.type !== "link" && token.type !== "image") || typeof token.href !== "string" ||
          unique.has(token.href) || items.length >= 64) return;
      unique.add(token.href);
      const file = linkedFile(owner, entry.uuid, token.href, token.type === "image", false);
      if (file) items.push(file);
    });
  } catch { /* 无法排版的消息不阻塞其余消息。 */ }
  return items;
}

function publicMessage<T extends Message>(entry: T, items: Source[], compact: boolean): T {
  const message = entry.message as MessageData | null;
  const content = message?.content;
  if (entry.type === "assistant" && Array.isArray(content)) {
    return { ...entry, message: { ...message, content: content.filter(b => b?.type !== "image" && b?.type !== "generatedImage") } };
  }
  if (entry.type !== "user" || !message) return entry;
  const declared: { name: string; kind: string }[] = [];
  const declare = (name: string, kind: string) => {
    if (!declared.some(it => it.name === name && it.kind === kind)) declared.push({ name, kind });
  };
  const details = message.details?.attachments;
  if (Array.isArray(details)) for (const part of details) {
    if (typeof part?.name === "string" && safeName(part.name)) declare(part.name, part.kind === "image" ? "image" : "doc");
  }
  if (compact) {
    for (const item of items) declare(item.metadata.name, item.metadata.mime.startsWith("image/") ? "image" : "doc");
  }
  const publicText = (text: string) => text.replace(marker, (source, kind: string, raw: string) => {
    const leaf = path.basename(raw.trim().replaceAll("\\", "/"));
    const name = items.find(item => item.metadata.attachment === leaf)?.metadata.name ?? leaf;
    return source.replace(raw, safeName(name) ? name : (kind === "Image" ? "图片" : "文件"));
  });
  const visible = typeof content === "string" ? publicText(content) : !Array.isArray(content) ? content :
    content.filter(b => b?.type !== "image" || !(compact || entry.image_stripped))
      .map(b => b?.type === "text" && typeof b.text === "string" ? { ...b, text: publicText(b.text) } : b);
  return { ...entry, message: { ...message, content: visible, details: declared.length ? { attachments: declared } : undefined } };
}

/** 不为文件路径发起读取，也不在历史里重复放入大图。仅分发本次窗口内的元数据和少量已有缩略图。 */
export function projectSessionFiles<T extends Message>(owner: Owner, messages: T[], compact = true): Array<T & { mobileFiles?: RemoteSessionFile[] }> {
  let budget = 1024 * 1024;
  return messages.map(entry => {
    const items = sources(owner, entry);
    const visible = publicMessage(entry, items, compact);
    if (!items.length || (!compact && entry.type === "user")) return visible;
    return {
      ...visible,
      mobileFiles: items.map(({ metadata, embedded }) => {
        // 不把上传缓存的存储名、随机前缀或目录下发给移动端。
        const ref = metadata.attachment ? { ...metadata, attachment: metadata.name } : metadata;
        if (!embedded || embedded.length > PREVIEW_LIMIT || embedded.length > budget) return ref;
        budget -= embedded.length;
        return { ...ref, preview: embedded };
      }),
    };
  });
}

/** 路径必须与授权根下的真实路径一致，禁止符号链接、目录、硬链接和个人配置。 */
async function readConfined(owner: Owner, source: Source) {
  if (!source.file && source.embedded) {
    if (source.embedded.length > Math.ceil(MAX_BYTES / 3) * 4) throw tooLarge();
    if (!/^[a-zA-Z0-9+/]+={0,2}$/.test(source.embedded)) throw denied();
    return Buffer.from(source.embedded, "base64");
  }
  const candidate = source.file;
  if (!candidate) throw denied();
  const root = path.resolve(source.upload ? path.join(emHome(), "uploads") : resolveHome(owner.root));
  if (root === path.parse(root).root || !path.relative(root, os.homedir()) || !within(root, candidate) ||
      /^(?:\\\\|\/\/)/.test(root) || !source.upload && pathHitsAny(candidate, [emHome(), ...protectedCredentialPaths()], root)) throw denied();
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw denied();
  const realRoot = await realpath(root);
  if (path.relative(os.homedir(), realRoot) === "" || realRoot === path.parse(realRoot).root) throw denied();
  const local = path.join(realRoot, path.relative(root, candidate));
  const check = async () => {
    if (path.relative(await realpath(root), realRoot) || path.relative(await realpath(candidate), local)) throw denied();
    const info = await lstat(candidate, { bigint: true });
    if (!info.isFile() || !info.ino || info.nlink !== 1n || info.isSymbolicLink()) throw denied();
    if (info.size > BigInt(MAX_BYTES)) throw tooLarge();
    return info;
  };
  const expected = await check();
  const handle = await open(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const same = (info: typeof expected) => info.isFile() && info.dev === expected.dev && info.ino === expected.ino &&
      info.size === expected.size && info.mtimeNs === expected.mtimeNs && info.nlink === 1n;
    if (!same(await handle.stat({ bigint: true }))) throw denied();
    const bytes = Buffer.alloc(Number(expected.size));
    let offset = 0;
    while (offset < bytes.length) {
      const result = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!result.bytesRead) throw denied();
      offset += result.bytesRead;
    }
    if (!same(await check()) || !same(await handle.stat({ bigint: true }))) throw denied();
    if (source.upload && mobileUploadName(path.basename(candidate), owner.projectId, owner.sessionId) !== source.metadata.name) throw denied();
    return bytes;
  } finally { await handle.close(); }
}

function validateContents(bytes: Buffer, metadata: RemoteSessionFile) {
  if (bytes.length > MAX_BYTES) throw tooLarge();
  if (metadata.mime.startsWith("image/")) {
    const ext = detectImage(bytes.subarray(0, 16).toString("base64"));
    if (!ext || types[ext] !== metadata.mime) throw denied();
  } else if (metadata.mime === "application/pdf") {
    if (bytes.toString("ascii", 0, 5) !== "%PDF-") throw denied();
  } else if (metadata.mime.startsWith("text/") || metadata.mime === "application/json") {
    if (!isUtf8(bytes) || bytes.includes(0) || badText.test(bytes.toString("utf8"))) throw denied();
  } else if (metadata.mime.includes("openxmlformats")) {
    if (bytes.readUInt32BE(0) !== 0x504b0304) throw denied();
  } else if (bytes.subarray(0, 8).toString("hex") !== "d0cf11e0a1b11ae1") throw denied();
}

/**
 * 一次只为同一设备保留一份读取快照。短期分块既避免大包卡住消息流，也不会混入传输中被改写的内容。
 * 连接关闭、撤销、切换项目或会话都不能续读这份快照。每块仍由命令路由重新校验项目和会话。
 */
export class RemoteSessionFiles {
  private transfers = new Map<string, Download>();
  private reading = new Set<string>();

  private forget(device: string) {
    const previous = this.transfers.get(device);
    if (!previous) return;
    clearTimeout(previous.timer);
    previous.unwatch?.();
    this.transfers.delete(device);
    previous.bytes.fill(0);
  }

  async read(owner: Owner, device: string, connection: string, raw: unknown, authorized: () => void,
    signal?: AbortSignal): Promise<RemoteSessionFileChunk> {
    const check = () => {
      authorized();
      if (signal?.aborted) throw denied();
    };
    check();
    const request = remoteFileReadSchema.safeParse(raw);
    if (!request.success || this.reading.has(device)) throw denied();
    const { id, offset, revision } = request.data;
    this.reading.add(device);
    try {
      let active = this.transfers.get(device);
      if (!offset && !revision) {
        this.forget(device);
        const entryId = Buffer.from(id.split(".")[0], "base64url").toString("utf8");
        const messages = await getSessionMessages(owner.sessionId, owner.root, "activity");
        check();
        const entry = messages.find(m => m.uuid === entryId);
        const source = entry && sources(owner, entry).find(item => item.metadata.id === id);
        if (!source) throw denied();
        const bytes = await readConfined(owner, source);
        try {
          check();
          validateContents(bytes, source.metadata);
        } catch (error) {
          bytes.fill(0);
          throw error;
        }
        active = { owner, check, bytes, revision: randomUUID(), connection, metadata: source.metadata, offset: 0 };
        this.transfers.set(device, active);
        if (signal) {
          const abort = () => this.forget(device);
          signal.addEventListener("abort", abort, { once: true });
          active.unwatch = () => signal.removeEventListener("abort", abort);
        }
      }
      if (!active || active.connection !== connection || active.owner.projectId !== owner.projectId ||
          active.owner.sessionId !== owner.sessionId || active.owner.root !== owner.root || active.metadata.id !== id ||
          active.offset !== offset || (offset > 0 && active.revision !== revision) || (offset === 0 && revision)) throw denied();
      active.check();
      const end = Math.min(active.bytes.length, offset + CHUNK_BYTES);
      const data = active.bytes.toString("base64", offset, end);
      active.offset = end;
      if (end === active.bytes.length) this.forget(device);
      else {
        clearTimeout(active.timer);
        active.timer = setTimeout(() => this.forget(device), 60_000);
        active.timer.unref();
      }
      check();
      const { name, mime } = active.metadata;
      return { id, name, mime, size: active.bytes.length, offset, revision: active.revision, data };
    } catch (error) {
      this.forget(device);
      check();
      if ((error as { code?: string }).code === "FILE_TOO_LARGE") throw tooLarge();
      throw denied();
    } finally { this.reading.delete(device); }
  }
}
