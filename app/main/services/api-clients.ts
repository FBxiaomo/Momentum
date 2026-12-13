/**
 * 外部 API 客户端 — Vision（DashScope）和 Web Fetch（Tavily）
 *
 * 从 builtin-mcp.ts 拆出，与工具定义解耦。
 */

import { existsSync, readFileSync } from "node:fs";
import { basename, extname } from "node:path";
import { resolveHome, IMAGE_MIME, emHome } from "../utils/paths";
import { dropLegacyEncryptedApiKeys } from "./settings-legacy";
import { hasWebFetchKey, WEB_ACCESS_PROVIDER_NAMES } from "../../shared/web-access";
import { searchProvider } from "./web-search-providers";
import { apiKeysFromDisk, readWebAccessSettings } from "./em-settings-schema";

// ── Config ──────────────────────────────────────────

// 视觉模型/API 地址可配置:em-settings 的 capabilities.vision.model / .baseUrl / .mode,
// 默认 qwen3.7-flash + 公共 DashScope(阿里云百炼免费额度可用)
const DEFAULT_VISION_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
const DEFAULT_VISION_MODEL = "qwen3.7-flash";

type VisionMode = "openai" | "anthropic";

function readVisionConfig(): { baseUrl: string; model: string; mode: VisionMode } {
  const keys = readApiKeys();
  return {
    baseUrl: keys.VISION_BASE_URL || DEFAULT_VISION_BASE_URL,
    model: keys.VISION_MODEL || DEFAULT_VISION_MODEL,
    mode: keys.VISION_MODE === "anthropic" ? "anthropic" : "openai",
  };
}

// ── Settings helpers ────────────────────────────────

function readEmSettings(): Record<string, unknown> {
  const p = `${emHome()}/em-settings.json`;
  try {
    if (!existsSync(p)) return {};
    return JSON.parse(readFileSync(p, "utf-8"));
  } catch { return {}; }
}

function readApiKeys(): Record<string, string> {
  const raw = readEmSettings();
  // 磁盘上是分组结构（capabilities.* + env 池），这里组装回「环境变量名 → 值」的 Record——键名即
  // 注入给 MCP server 的环境变量名，不能改成嵌套对象。apiKeysFromDisk 内含旧扁平结构兜底。
  // 1.4 回退后明文落盘；磁盘残留的旧 safeStorage 密文（em-v1: 前缀）不可解密 → 丢弃视为未配置
  return dropLegacyEncryptedApiKeys(apiKeysFromDisk(raw) ?? (raw.apiKeys as Record<string, string> | undefined)) || {};
}

/**
 * 能力是否可用 —— **只看 key 有没有填**（用户 2026-09-15 拍板：不再设开关，填写即启用）。
 *
 * 此前是「开关 on + key 非空」两个条件，于是存在"填了 key 却没打开开关"的静默失效：
 * 界面上看不出差别，模型那边工具就是不出现。收成单一判据后不可能再出现这种状态；
 * 想关掉某项能力就清空对应的 key。
 */
export function currentWebAccess() {
  return readWebAccessSettings(readEmSettings());
}

export function isToolEnabled(name: "vision" | "webFetch" | "webSearch"): boolean {
  // 判据是 **key 本身**：填了即启用、清空即停用。trim 后判空——只写了空白的 key 不算已配置
  // （否则工具会注册出来，调用时才因为 key 无效失败）。
  if (name === "vision") return !!readApiKeys().VISION_API_KEY?.trim();
  const web = currentWebAccess();
  return name === "webFetch" ? hasWebFetchKey(web) : Boolean(web.keys[web.provider]);
}

// ── Vision ──────────────────────────────────────────

export async function describeImage(args: { path: string; prompt?: string }): Promise<string> {
  const keys = readApiKeys();
  const key = keys.VISION_API_KEY;
  if (!key) return "VISION_API_KEY 未配置，请在设置中填写 API Key。";

  const src = resolveHome(args.path);
  const promptText = args.prompt || "Describe this image in detail.";

  // 图片 → base64（URL 直用 / 本地读取）
  let imageBase64: string;
  let isUrl = false;
  if (src.startsWith("http://") || src.startsWith("https://")) {
    imageBase64 = src;
    isUrl = true;
  } else {
    if (!existsSync(src)) return `文件不存在: ${src}`;
    imageBase64 = readFileSync(src).toString("base64");
  }

  const { baseUrl, model, mode } = readVisionConfig();

  // ── Anthropic 兼容模式(messages API:system 参数 + content 块)──
  if (mode === "anthropic") {
    const mime = isUrl ? undefined : (IMAGE_MIME[extname(basename(src)).toLowerCase()] || "image/png");
    const userContent: Array<Record<string, unknown>> = [
      { type: "text", text: promptText },
      isUrl
        ? { type: "image", source: { type: "url", url: imageBase64 } }
        : { type: "image", source: { type: "base64", media_type: mime, data: imageBase64 } },
    ];
    const body = {
      model,
      max_tokens: 1024,
      system: "You are a helpful assistant that describes images in detail.",
      messages: [{ role: "user", content: userContent }],
      thinking: { type: "disabled" },
    };
    const resp = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const err = await resp.text().catch(() => "");
      return `视觉 API 请求失败 (${resp.status}): ${err.slice(0, 300)}`;
    }
    let data: Record<string, unknown>;
    try { data = await resp.json() as any; }
    catch { return "视觉 API 返回格式错误"; }
    const content = data.content as Array<{ type?: string; text?: string }> | undefined;
    const text = content?.find((b) => b.type === "text")?.text;
    return text || "(无描述)";
  }

  // ── OpenAI 兼容模式(chat/completions:平铺 messages)──
  const imageContent = isUrl
    ? { type: "image_url", image_url: { url: imageBase64 } }
    : { type: "image_url", image_url: { url: `data:${IMAGE_MIME[extname(basename(src)).toLowerCase()] || "image/png"};base64,${imageBase64}` } };
  const body = {
    model,
    messages: [{ role: "user", content: [{ type: "text", text: promptText }, imageContent] }],
    max_tokens: 1024,
  };
  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!resp.ok) {
    const err = await resp.text().catch(() => "");
    return `视觉 API 请求失败 (${resp.status}): ${err.slice(0, 300)}`;
  }
  let data: Record<string, unknown>;
  try { data = await resp.json() as any; }
  catch { return "视觉 API 返回格式错误"; }
  const choices = data.choices as Array<{ message?: { content?: string } }> | undefined;
  return choices?.[0]?.message?.content || "(无描述)";
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const deadline = AbortSignal.timeout(15000);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

async function fetchDeepSeekPage(key: string, url: string, signal?: AbortSignal): Promise<{ title?: string; content?: string }> {
  const response = await fetch("https://api.deepseek.com/v1/tools/fetch", {
    method: "POST",
    redirect: "error",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    signal: requestSignal(signal),
  });
  if (response.status === 401) throw new Error("DeepSeek API Key 无效，请在联网能力设置中检查。");
  if (response.status === 402) throw new Error("DeepSeek 账号余额不足。");
  if (response.status === 429) throw new Error("DeepSeek 请求过于频繁，请稍后重试。");
  if (!response.ok) throw new Error(`DeepSeek 请求失败（HTTP ${response.status}）。`);
  return await response.json() as { title?: string; content?: string };
}

interface DoubaoFetchResponse {
  ResponseMetadata?: { Error?: { CodeN?: number; Code?: string } };
  Result?: { Data?: { StatusCode: number; Title?: string | null; ContentText?: string | null } } | null;
}

const DOUBAO_FETCH_ERRORS: Partial<Record<number, string>> = {
  10400: "请检查网页地址。",
  10403: "请检查 API Key 和网页抓取的开通状态。",
  10406: "免费额度已用尽，请检查网页抓取的按量后付费开通状态。",
  10407: "当前没有可用的免费额度，请检查账号设置。",
  10408: "网页抓取服务不可用，请检查开通状态。",
  10409: "网页抓取需使用豆包搜索的按量后付费 API Key。",
  10410: "网页抓取的付费服务不可用，请检查开通状态。",
  10412: "调用额度不足，请检查账号状态。",
  10413: "服务拒绝抓取该网页。",
  700429: "请求过于频繁，请稍后重试。",
  700901: "API Key 无效，请在联网能力设置中检查。",
};

async function fetchDoubaoPage(key: string, url: string, signal?: AbortSignal): Promise<{ title?: string; content?: string }> {
  // https://docs.volcengine.com/docs/networked-search/doubao-search-web-analysis-fetch?lang=zh
  const request = requestSignal(signal);
  let response: Response;
  let data: DoubaoFetchResponse | undefined;
  try {
    request.throwIfAborted();
    response = await fetch("https://open.feedcoopapi.com/search_api/fetch", {
      method: "POST",
      redirect: "error",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ Url: url }),
      signal: request,
    });
    data = await response.json().catch(() => undefined) as DoubaoFetchResponse | undefined;
    request.throwIfAborted();
  } catch {
    signal?.throwIfAborted();
    if (request.aborted) throw new Error("火山豆包网页抓取请求超时，请稍后重试。");
    throw new Error("火山豆包网页抓取请求失败，请检查网络连接。");
  }

  const error = data?.ResponseMetadata?.Error;
  const reason = DOUBAO_FETCH_ERRORS[Number(error?.CodeN ?? error?.Code)];
  if (reason) throw new Error(`火山豆包：${reason}`);
  if (response.status === 401 || response.status === 403) throw new Error("火山豆包：请检查 API Key 和网页抓取的开通状态。");
  if (response.status === 429) throw new Error("火山豆包：请求过于频繁，请稍后重试。");
  if (response.status === 408 || response.status === 504) throw new Error("火山豆包网页抓取请求超时，请稍后重试。");
  if (!response.ok) throw new Error(`火山豆包网页抓取请求失败（HTTP ${response.status}）。`);
  if (error) throw new Error("火山豆包网页抓取失败，请稍后重试。");

  const page = data?.Result?.Data;
  if (!page || !Number.isInteger(page.StatusCode)) throw new Error("火山豆包未返回有效的网页抓取结果。");
  if (page.StatusCode < 200 || page.StatusCode >= 300) throw new Error(`火山豆包访问目标网页失败（HTTP ${page.StatusCode}）。`);
  return {
    title: typeof page.Title === "string" ? page.Title : undefined,
    content: typeof page.ContentText === "string" ? page.ContentText : undefined,
  };
}

// ── Web Fetch ───────────────────────────────────────

export async function webFetch(args: { url: string; prompt?: string }, signal?: AbortSignal): Promise<string> {
  const requestedUrl = URL.parse(args.url);
  if (!requestedUrl || !["http:", "https:"].includes(requestedUrl.protocol) || requestedUrl.username || requestedUrl.password) {
    throw new Error("请提供不含用户名或密码的 HTTP 或 HTTPS 地址。");
  }
  const { fetchProvider, keys } = readWebAccessSettings(readEmSettings());
  if (fetchProvider === "off") throw new Error("网页抓取已关闭。");
  const key = keys[fetchProvider];
  const providerName = WEB_ACCESS_PROVIDER_NAMES[fetchProvider];
  if (!key) throw new Error(`${providerName} 网页抓取服务未配置。`);

  if (fetchProvider === "deepseek" || fetchProvider === "doubao") {
    const url = URL.parse(args.url);
    if (!url?.hostname || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("请提供不含用户名或密码的 HTTP 或 HTTPS 地址。");
    }
    if (fetchProvider === "deepseek" && args.url.length > 8192) throw new Error("DeepSeek 网页地址不能超过 8192 个字符。");
    const page = fetchProvider === "doubao"
      ? await fetchDoubaoPage(key, args.url, signal)
      : await fetchDeepSeekPage(key, args.url, signal);
    if (!page.content?.trim()) throw new Error(`${providerName} 未取得网页正文。`);
    return `[Web Fetch: ${args.url}]\n${page.title ? page.title + "\n" : ""}${page.content.slice(0, 50000)}`;
  }

  try {
    const resp = await fetch("https://api.tavily.com/extract", {
      method: "POST", redirect: "error",
      headers: { "Content-Type": "application/json" },
      signal: requestSignal(signal),
      body: JSON.stringify({ api_key: key, urls: [args.url], extract_depth: "basic", format: "markdown" }),
    });
    if (resp.ok) {
      const data = await resp.json() as { results?: Array<{ raw_content?: string; url?: string }> };
      const content = data.results?.[0]?.raw_content;
      if (content) return `[Web Fetch: ${args.url}]\n${content.slice(0, 50000)}`;
    }
  } catch { signal?.throwIfAborted(); }

  try {
    if (!/^https?:\/\//i.test(args.url)) return "只支持 http/https URL";
    const resp = await fetch(args.url, {
      headers: { "User-Agent": "Momentum/1.0" },
      signal: requestSignal(signal),
    });
    if (!resp.ok) return `抓取失败 (${resp.status})`;
    const ct = resp.headers.get("content-type") || "";
    if (!ct.includes("text/") && !ct.includes("application/json")) return `不支持的内容类型: ${ct}`;
    const text = await resp.text();
    const result = ct.includes("text/html")
      ? text.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "").replace(/<[^>]+>/g, " ").replace(/\s{2,}/g, "\n").trim()
      : text;
    return `[Web Fetch: ${args.url}]\n${result.slice(0, 50000)}`;
  } catch (e) {
    return `抓取失败: ${(e as Error).message}`;
  }
}

export async function webSearch(args: { query: string; max_results?: number }): Promise<string> {
  const { provider, keys } = readWebAccessSettings(readEmSettings());
  const query = args.query.trim();
  const maxResults = Math.min(Math.max(Math.floor(Number(args.max_results) || 5), 1), 20);
  const outcome = await searchProvider(provider, keys[provider], query, maxResults);
  if ("error" in outcome) return outcome.error;
  if (!outcome.results.length) return `[Web Search: ${query}]\n没有匹配结果。换个关键词试试。`;
  const lines = outcome.results.map((result, index) =>
    `${index + 1}. ${result.title || "(无标题)"} — ${result.url}\n   ${result.snippet}`.trim());
  return `[Web Search: ${query}]（${outcome.results.length} 条）\n${lines.join("\n\n")}`;
}
