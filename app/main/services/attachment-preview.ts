import fs from "node:fs";
import path from "node:path";
import type { AttachmentPreview } from "../../shared/attachment-preview";
import { isImagePath } from "../../shared/image-files";
import { emHome, IMAGE_MIME } from "../utils/paths";
import { extractDocumentText } from "./doc-extract";

const MAX_ATTACHMENT_SIZE = 20 * 1024 * 1024;
const MAX_IMAGE_SIZE = 32 * 1024 * 1024;
const MAX_TEXT_SIZE = 400_000;
const DOCUMENT_EXTENSIONS = new Set([".pdf", ".docx", ".doc", ".rtf", ".xls", ".xlsx", ".pptx"]);

export async function readAttachmentPreview(filePath: string, imageOnly = false): Promise<AttachmentPreview> {
  const uploads = path.join(emHome(), "uploads");
  const file = path.resolve(filePath);
  // Chat uploads are direct children named by saveUpload. Never follow links out of the cache.
  if (!path.isAbsolute(filePath) || path.relative(uploads, path.dirname(file)) !== ""
    || !/^\d{13}-.+$/u.test(path.basename(file))) return { kind: "unavailable", reason: "missing" };
  try {
    const folder = await fs.promises.lstat(uploads);
    const named = await fs.promises.lstat(file);
    if (!folder.isDirectory() || !named.isFile() || named.nlink !== 1) return { kind: "unavailable", reason: "missing" };
    const image = isImagePath(file);
    const maxSize = image ? MAX_IMAGE_SIZE : MAX_ATTACHMENT_SIZE;
    if (named.size > maxSize) return { kind: "unavailable", reason: "too-large" };
    if (imageOnly && !image) return { kind: "unavailable", reason: "unsupported" };
    const ext = path.extname(file).toLowerCase();
    const mime = IMAGE_MIME[ext] ?? (ext === ".ico" ? "image/x-icon" : undefined);
    if (image && !mime) return { kind: "unavailable", reason: "unsupported" };
    if (DOCUMENT_EXTENSIONS.has(ext)) {
      const document = await extractDocumentText(file);
      return document?.ok
        ? { kind: "text", text: document.text, truncated: document.truncated }
        : { kind: "unavailable", reason: "unsupported" };
    }
    const fd = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.dev !== named.dev || stat.ino !== named.ino || stat.nlink !== 1) {
        return { kind: "unavailable", reason: "missing" };
      }
      if (stat.size > maxSize) return { kind: "unavailable", reason: "too-large" };
      const limit = mime ? stat.size : Math.min(MAX_TEXT_SIZE, stat.size);
      const buffer = Buffer.alloc(limit);
      let length = 0;
      while (length < limit) {
        const read = (await fd.read(buffer, length, limit - length, null)).bytesRead;
        if (!read) break;
        length += read;
      }
      const bytes = buffer.subarray(0, length);
      if (image && mime) return { kind: "image", dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
      if (bytes.includes(0)) return { kind: "unavailable", reason: "unsupported" };
      const truncated = stat.size > length;
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: truncated });
        return { kind: "text", text, truncated };
      } catch {
        return { kind: "unavailable", reason: "unsupported" };
      }
    } finally { await fd.close(); }
  } catch {
    return { kind: "unavailable", reason: "missing" };
  }
}
