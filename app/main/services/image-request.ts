import type { Context } from "@earendil-works/pi-ai";

type Resize = typeof import("@earendil-works/pi-coding-agent").resizeImage;

// Only the transport copy changes. Preserve every image slot, including current
// attachments and screenshots, even when a decoder cannot handle a format.
export async function shrinkRequestImages(context: Context, signal: AbortSignal,
  resize?: Resize, target = 3 * 1024 * 1024): Promise<Context> {
  let count = 0, bytes = 0;
  for (const message of context.messages) {
    if (message.role !== "user" && message.role !== "toolResult") continue;
    if (typeof message.content === "string") continue;
    for (const part of message.content) {
      if (part.type !== "image") continue;
      count++;
      bytes += part.data.length;
    }
  }
  if (!count || bytes <= 4096) return context;
  const maxBytes = Math.max(8192, Math.floor(Math.min(target, bytes / 2) * 0.75 / count));
  const messages = context.messages.slice();
  let changed = false;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== "user" && message.role !== "toolResult") continue;
    if (typeof message.content === "string") continue;
    const content = message.content.slice();
    for (let j = 0; j < content.length; j++) {
      signal.throwIfAborted();
      const part = content[j];
      if (part.type !== "image" || part.data.length <= maxBytes * 4 / 3) continue;
      resize ??= (await import("@earendil-works/pi-coding-agent")).resizeImage;
      const small = await resize(Buffer.from(part.data, "base64"), part.mimeType,
        { maxWidth: 1280, maxHeight: 1280, maxBytes, jpegQuality: 78 }).catch(() => null);
      if (!small?.data || small.data.length >= part.data.length) continue;
      content[j] = { ...part, data: small.data, mimeType: small.mimeType };
      changed = true;
      messages[i] = { ...message, content };
    }
  }
  return changed ? { ...context, messages } : context;
}
