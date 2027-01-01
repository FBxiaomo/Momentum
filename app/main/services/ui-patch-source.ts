import { UI_PATCH_FILE_LIMIT, UI_PATCH_MANIFEST_LIMIT } from "../../shared/ui-patch-manifest";
import type { UpdatePreferences } from "../../shared/app-update";

const origin = "https://raw.githubusercontent.com/FBxiaomo/Momentum/ui-patches/";
type Fetch = (url: string, options: RequestInit) => Promise<Response>;

/** 在读取时就限制大小，不能依赖代理返回的 Content-Length。 */
async function readResponse(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel().catch(() => {});
    throw Error("UI patch download unavailable");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(limit);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return bytes.subarray(0, offset);
      if (offset + value.byteLength > limit) throw Error("UI patch download exceeds limit");
      bytes.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function uiPatchSource(version: string, source: UpdatePreferences["source"], fetch: Fetch) {
  if (!/^\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?$/.test(version)) throw Error("Unsupported UI patch baseline");
  // 订阅下一轮内测不会改变已安装整包的接口或补丁渠道。
  const channel = version.includes("-rc.") ? "rc" : "stable";
  const get = async (key: string, limit: number, optional = false) => {
    const direct = origin + key;
    const proxy = "https://gh-proxy.com/" + direct;
    const urls = source === "auto" ? [direct, proxy] : [source === "proxy" ? proxy : direct];
    for (const url of urls) {
      try {
        const response = await fetch(url, {
          method: "GET", redirect: "error", credentials: "omit", cache: "no-store",
          signal: AbortSignal.timeout(optional ? 12_000 : 90_000),
        });
        if (optional && response.status === 404) {
          await response.body?.cancel().catch(() => {});
          return null;
        }
        const bytes = await readResponse(response, limit);
        // 资源长度来自签名清单，流提前结束也按传输失败回退到备用源。
        if (!optional && bytes.length !== limit) throw Error("UI patch size mismatch");
        return bytes;
      } catch (error) {
        if (url === urls.at(-1)) throw error;
      }
    }
    throw Error("UI patch source unavailable");
  };
  return {
    channel,
    async manifest() {
      const bytes = await get(channel + "/" + version + "/latest.json", UI_PATCH_MANIFEST_LIMIT, true);
      return bytes ? new TextDecoder("utf-8", { fatal: true }).decode(bytes) : null;
    },
    async blob(sha256: string, size: number) {
      if (!/^[a-f0-9]{64}$/.test(sha256)) throw Error("Invalid UI patch blob id");
      if (!Number.isSafeInteger(size) || size < 1 || size > UI_PATCH_FILE_LIMIT) throw Error("Invalid UI patch size");
      const bytes = await get("blobs/" + sha256, size);
      if (!bytes) throw Error("UI patch resource unavailable");
      return bytes;
    },
  };
}
