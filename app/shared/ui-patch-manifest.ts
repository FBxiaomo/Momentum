// 发布工具和桌面端使用同一套格式约束。签名覆盖 payload 的原始 UTF-8 字节。
export const UI_PATCH_MANIFEST_LIMIT = 1024 * 1024;
export const UI_PATCH_FILE_LIMIT = 32 * 1024 * 1024;
const MAX_FILES = 2048;
const MAX_TOTAL = 160 * 1024 * 1024;

export interface UiPatchFile {
  path: string;
  size: number;
  sha256: string;
}

export interface UiPatchManifest {
  schema: 1;
  channel: "stable" | "rc";
  baseVersion: string;
  revision: number;
  files: UiPatchFile[];
}

function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parse(text: string): unknown {
  if (typeof text !== "string" || text.length > UI_PATCH_MANIFEST_LIMIT
    || new TextEncoder().encode(text).length > UI_PATCH_MANIFEST_LIMIT) throw Error("UI patch manifest too large");
  return JSON.parse(text);
}

export function parseUiPatchEnvelope(text: string): { payload: string; signature: string } {
  const envelope = parse(text);
  if (!fields(envelope, ["payload", "signature"]) || typeof envelope.payload !== "string"
    || typeof envelope.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(envelope.signature)) {
    throw Error("Invalid UI patch envelope");
  }
  return { payload: envelope.payload, signature: envelope.signature };
}

export function isUiPatchPath(name: string): boolean {
  if (name === "index.html") return true;
  if (name.length > 180 || name.toLowerCase().startsWith("fonts/sart-sans/")) return false;
  const parts = name.split("/");
  if (parts.length > 6 || parts.some(p => /^(?:con|prn|aux|nul|com\d|lpt\d) *(?:\.|$)/i.test(p))) return false;
  const file = parts.pop()!;
  if (!/^[A-Za-z0-9_-][A-Za-z0-9_. -]*$/.test(file)) return false;
  if (!parts.length) return /\.(?:png|svg)$/.test(file);
  return ["assets", "monacoeditorwork", "fonts"].includes(parts[0]!)
    && parts.every(p => /^[A-Za-z0-9_-]+$/.test(p))
    && /\.(?:js|css|png|svg|webp|avif|ico|gif|ttf|woff2?|txt|jpe?g)$/.test(file);
}

export function parseUiPatchManifest(payload: string): UiPatchManifest {
  const data = parse(payload);
  if (!fields(data, ["schema", "channel", "baseVersion", "revision", "files"]) || data.schema !== 1
    || (data.channel !== "stable" && data.channel !== "rc")
    || typeof data.baseVersion !== "string" || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}(?:-rc\.[1-9]\d*)?$/.test(data.baseVersion)
    || typeof data.revision !== "number" || !Number.isSafeInteger(data.revision) || data.revision < 1
    || !Array.isArray(data.files) || data.files.length > MAX_FILES) throw Error("Invalid UI patch manifest");
  const names = new Set<string>(), sizes = new Map<string, number>();
  const files: UiPatchFile[] = [];
  let total = 0;
  for (const item of data.files) {
    if (!fields(item, ["path", "size", "sha256"]) || typeof item.path !== "string" || !isUiPatchPath(item.path)
      || names.has(item.path.toLowerCase()) || typeof item.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(item.sha256)
      || typeof item.size !== "number" || !Number.isSafeInteger(item.size) || item.size < 1 || item.size > UI_PATCH_FILE_LIMIT
      || (sizes.has(item.sha256) && sizes.get(item.sha256) !== item.size)) throw Error("Invalid UI patch file");
    total += item.size;
    if (total > MAX_TOTAL) throw Error("UI patch files too large");
    names.add(item.path.toLowerCase());
    sizes.set(item.sha256, item.size);
    files.push({ path: item.path, size: item.size, sha256: item.sha256 });
  }
  if (!names.has("index.html")) throw Error("UI patch entry missing");
  return { schema: 1, channel: data.channel, baseVersion: data.baseVersion, revision: data.revision, files };
}
