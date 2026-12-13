import type { ModelDiscoveryInput, ModelDiscoveryResult } from "../../shared/provider-test";
import type { ExtraModelCapability } from "../../shared/platform-presets";
import { getStaticModelSpec } from "./pi-init-static";

function positive(...candidates: unknown[]): number | undefined {
  return candidates.find(n => typeof n === "number" && Number.isSafeInteger(n) && n > 0) as number | undefined;
}

function label(value: unknown) {
  return typeof value === "string" && value.trim().length <= 300 && !/[\x00-\x1f]/.test(value) ? value.trim() : "";
}

/** 只读取用户指定端点的模型目录。禁止带密钥重定向，不回传原始响应或异常。 */
export async function discoverProviderModels(input: ModelDiscoveryInput): Promise<ModelDiscoveryResult> {
  let url: URL;
  try { url = new URL(input.baseUrl.trim()); } catch { return { error: "url" }; }
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(local && url.protocol === "http:")) || url.username || url.password || url.search || url.hash) {
    return { error: "url" };
  }
  const key = input.apiKey.trim();
  if (key.startsWith("!") || /[\r\n]/.test(key)) return { error: "key" };
  const claude = input.apiType === "anthropic-messages";
  const base = url.pathname.replace(/\/+$/, "").replace(/\/(chat\/completions|responses|messages|models)$/, "");
  url.pathname = (base || "/v1") + "/models";
  const headers: Record<string, string> = { accept: "application/json" };
  if (claude) headers["anthropic-version"] = "2023-06-01";
  if (key) headers[claude ? "x-api-key" : "authorization"] = claude ? key : "Bearer " + key;
  const signal = AbortSignal.timeout(15000);
  const models = new Map<string, ExtraModelCapability>();
  try {
    let bytes = 0;
    for (let page = 0; page < 20; page++) {
      const response = await fetch(url, { headers, redirect: "error", signal });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return { error: response.status === 401 || response.status === 403 ? "key" : "unsupported" };
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > 5_000_000) { await reader.cancel(); return { error: "large" }; }
        chunks.push(value);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const data = Array.isArray(body) ? body : body?.data ?? body?.models;
      if (!Array.isArray(data)) return { error: "unsupported" };
      for (const item of data) {
        const id = label(typeof item === "string" ? item : item?.id ?? item?.name);
        if (!id || models.has(id) || (key && id.includes(key))) continue;
        const spec = getStaticModelSpec(id);
        const name = label(item.display_name ?? item.name);
        models.set(id, {
          id, name: name && !(key && name.includes(key)) ? name : id,
          contextWindow: positive(item.context_length, item.context_window, item.contextWindow, item.max_input_tokens, spec?.contextWindow),
          maxTokens: positive(item.max_output_tokens, item.maxTokens, item.top_provider?.max_completion_tokens, spec?.maxTokens),
          ...(typeof spec?.reasoning === "boolean" ? { reasoning: spec.reasoning } : {}),
          ...(spec?.input?.includes("image") ? { input: ["text", "image"] } : {}),
        });
        if (models.size > 5000) return { error: "large" };
      }
      if (!body.has_more) return { models: [...models.values()] };
      const cursor = label(body.last_id);
      if (!cursor || cursor === url.searchParams.get("after_id")) return { error: "unsupported" };
      url.searchParams.set("after_id", cursor);
    }
    return { error: "large" };
  } catch (error) {
    return { error: error instanceof SyntaxError ? "unsupported" : "network" };
  }
}
