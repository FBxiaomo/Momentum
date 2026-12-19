/**
 * iLink HTTP 客户端：请求头、超时、uint64 无损解析、错误分类。
 *
 * 三条来自官方实现踩坑记录的硬约束：
 * 1. **不要手动设置 `Content-Length`**：Node 24+ 的 undici 会以
 *    `UND_ERR_INVALID_ARG: invalid content-length header` 拒绝整个请求，导致所有调用失败
 *    （官方 2.4.2 为此专门移除了这一行）。交给 fetch 自行计算。
 * 2. **uint64 字段必须无损解析**：`message_id` / `msg_id` / `svr_id` 是 64 位整数字面量，
 *    直接 `JSON.parse` 会丢精度，导致去重与引用匹配全部错位。解析前给这三个键的字面量加引号。
 * 3. **长轮询超时按控制流处理**：客户端 35s 主动 abort 属于正常空轮询，返回空结果而不是抛错。
 */

import crypto from "node:crypto";
import {
  API_TIMEOUT_MS,
  BOT_AGENT,
  CONFIG_TIMEOUT_MS,
  ILINK_APP_CLIENT_VERSION,
  ILINK_APP_ID,
  ILINK_CHANNEL_VERSION,
  LONG_POLL_TIMEOUT_MS,
  type ILinkBaseInfo,
} from "./types";

export interface ILinkClientOptions {
  baseUrl: string;
  token?: string;
  /** 覆盖 base_info.channel_version（默认沿用 ILINK_CHANNEL_VERSION）。 */
  channelVersion?: string;
  /** 覆盖 base_info.bot_agent（默认 BOT_AGENT）。 */
  botAgent?: string;
}

/** 需要防精度丢失的 uint64 字段名。 */
const LOSSLESS_ID_FIELDS = new Set(["message_id", "msg_id", "svr_id"]);

/**
 * 在 `JSON.parse` 之前给 uint64 字段的字面量加引号。
 *
 * 只改写**对象属性位置**的数值，不碰字符串内部出现的同名文本。实现方式与官方
 * `parseWeixinApiJson` 同构：逐字符扫描字符串 token，确认其后紧跟 `:` 再判断键名。
 */
export function parseILinkJson<T>(rawText: string): T {
  if (!rawText.trim()) {
    throw new Error("iLink 返回了空响应体（HTTP 成功但无内容）");
  }
  let output = "";
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++];
      continue;
    }
    const stringStart = index;
    index++;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index++];
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') break;
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;

    let cursor = index;
    while (/\s/.test(rawText[cursor] ?? "")) cursor++;
    if (rawText[cursor] !== ":") continue;

    let key: unknown;
    try {
      key = JSON.parse(stringToken);
    } catch {
      continue;
    }
    if (typeof key !== "string" || !LOSSLESS_ID_FIELDS.has(key)) continue;

    output += rawText.slice(index, cursor + 1);
    cursor++;
    while (/\s/.test(rawText[cursor] ?? "")) output += rawText[cursor++];
    const numberStart = cursor;
    if (rawText[cursor] === "-") cursor++;
    while (/\d/.test(rawText[cursor] ?? "")) cursor++;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === "-")) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }
  return JSON.parse(output) as T;
}

/** `X-WECHAT-UIN`：随机 uint32 → 十进制字符串 → base64（每次请求重新生成）。 */
function randomWechatUin(): string {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf-8").toString("base64");
}

/** 错误分类，仅用于日志，不参与控制流。 */
export function classifyFetchError(error: unknown): "dns" | "tcp" | "tls" | "timeout" | "unknown" {
  if (error instanceof Error && error.name === "AbortError") return "timeout";
  const cause = (error as { cause?: unknown } | null)?.cause;
  const code = String((cause as { code?: string })?.code ?? "");
  const text = `${String(cause ?? error ?? "")} ${code}`;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(text)) return "dns";
  if (/ECONNREFUSED|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH/i.test(text)) return "tcp";
  if (/SSL|TLS|CERT|UNABLE_TO_VERIFY|DEPTH_ZERO/i.test(text)) return "tls";
  if (/ECONNRESET|UND_ERR_SOCKET|EPIPE/i.test(text)) return "tcp";
  return "unknown";
}

/** 判断是否「会话未就绪」型的 -2（见 types.ts 的说明）。 */
export function isStaleSessionRet(
  ret: number | undefined,
  errcode: number | undefined,
  errmsg: string | undefined,
): boolean {
  if (ret !== -2 && errcode !== -2) return false;
  return errmsg ? ["unknown error", "prepare failed"].includes(errmsg.toLowerCase()) : false;
}

export class ILinkHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(message);
    this.name = "ILinkHttpError";
  }
}

export class ILinkClient {
  private readonly options: ILinkClientOptions;

  constructor(options: ILinkClientOptions) {
    this.options = options;
  }

  private baseInfo(): ILinkBaseInfo {
    return {
      channel_version: this.options.channelVersion ?? ILINK_CHANNEL_VERSION,
      bot_agent: this.options.botAgent ?? BOT_AGENT,
    };
  }

  /** 带鉴权的 Bot POST 请求头。 */
  private postHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      AuthorizationType: "ilink_bot_token",
      "X-WECHAT-UIN": randomWechatUin(),
      "iLink-App-Id": ILINK_APP_ID,
      "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
    };
    const token = this.options.token?.trim();
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  /** 二维码 GET 请求头：只带客户端身份，**不带**鉴权与 WECHAT-UIN（与官方一致）。 */
  private getHeaders(): Record<string, string> {
    return {
      "iLink-App-Id": ILINK_APP_ID,
      "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
    };
  }

  private url(endpoint: string): string {
    return `${this.options.baseUrl.replace(/\/$/, "")}/${endpoint}`;
  }

  private async readJson<T>(response: Response, endpoint: string): Promise<T> {
    const raw = await response.text();
    if (!response.ok) {
      throw new ILinkHttpError(`iLink ${endpoint} HTTP ${response.status}`, response.status, raw.slice(0, 512));
    }
    return parseILinkJson<T>(raw);
  }

  /** 通用 POST：自动附带 base_info。 */
  async post<T>(
    endpoint: string,
    payload: Record<string, unknown>,
    timeoutMs = API_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<T> {
    const body = JSON.stringify({ ...payload, base_info: this.baseInfo() });
    const response = await fetch(this.url(endpoint), {
      method: "POST",
      headers: this.postHeaders(),
      body,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    return this.readJson<T>(response, endpoint);
  }

  /** 无鉴权 GET（仅二维码状态查询使用）。 */
  async get<T>(endpoint: string, timeoutMs = CONFIG_TIMEOUT_MS): Promise<T> {
    const response = await fetch(this.url(endpoint), {
      headers: this.getHeaders(),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return this.readJson<T>(response, endpoint);
  }

  /**
   * 长轮询收消息。
   *
   * 客户端超时（35s 内无新消息）是**正常控制流**：返回空 batch 并原样带回游标，
   * 本地超时不能证明服务已恢复。外部 abort（停止通道）则抛错，由调用方决定退出。
   */
  async getUpdates<T extends { ret?: number; msgs?: unknown[]; get_updates_buf?: string }>(
    syncBuf: string,
    timeoutMs = LONG_POLL_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<T & { localTimeout?: boolean }> {
    try {
      return await this.post<T>("ilink/bot/getupdates", { get_updates_buf: syncBuf }, timeoutMs, signal);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
        return { ret: 0, msgs: [], get_updates_buf: syncBuf, localTimeout: true } as unknown as T & { localTimeout: true };
      }
      throw error;
    }
  }
}
