import { randomUUID } from "node:crypto";

export const CHAT_PREVIEW_SCHEME = "momentum-preview";
const origin = `${CHAT_PREVIEW_SCHEME}://chat`;
const MAX_BYTES = 512 * 1024;
const MAX_PER_WINDOW = 8;
const previews = new Map<string, { owner: number; html: string }>();

export function createChatHtmlPreview(owner: number, html: string): string {
  if (!html.trim() || Buffer.byteLength(html) > MAX_BYTES) throw new Error("HTML 预览内容为空或超过大小上限");
  const owned = [...previews].filter(([, preview]) => preview.owner === owner);
  if (owned.length >= MAX_PER_WINDOW) previews.delete(owned[0]![0]);
  const url = `${origin}/${randomUUID()}`;
  previews.set(url, { owner, html });
  return url;
}

export function ownsChatHtmlPreview(owner: number, url: string): boolean {
  return previews.get(url)?.owner === owner;
}

export function releaseChatHtmlPreview(owner: number, url?: string): void {
  if (url !== undefined) {
    if (ownsChatHtmlPreview(owner, url)) previews.delete(url);
    return;
  }
  for (const [key, preview] of previews) if (preview.owner === owner) previews.delete(key);
}

export function serveChatHtmlPreview(request: Request): Response {
  const preview = previews.get(request.url);
  if (request.method !== "GET" || !preview) return new Response(null, { status: 404 });
  return new Response(preview.html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-DNS-Prefetch-Control": "off",
      "Content-Security-Policy": [
        "sandbox allow-scripts", "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'",
        "img-src data: blob:", "font-src data:", "media-src data: blob:", "form-action 'none'", "base-uri 'none'",
      ].join("; "),
    },
  });
}
