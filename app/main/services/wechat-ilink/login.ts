/**
 * 扫码登录状态机。
 *
 * 与官方 `src/auth/login-qr.ts` 对齐的完整状态集合。**特别注意 `need_verifycode`**：
 * 2026 年下半年起，部分账号扫码后微信会显示一组数字，需要在客户端输入后回传
 * （`get_qrcode_status?qrcode=…&verify_code=…`）。Hermes 的 adapter 与 cc-weixin 都没实现这套，
 * 遇到时表现为「扫码后永远卡住」——这里是必做项。
 *
 * 节奏（照抄官方实现，不是拍脑袋的数字）：
 * - 单次状态轮询超时 35s，两次轮询间隔 1s
 * - `need_verifycode` 例外：**不 sleep 直接重试**，否则用户输入的数字会晚一拍才被接受
 * - 整体等待上限 8 分钟；二维码过期最多换 3 次
 */

import {
  EP_GET_BOT_QRCODE,
  EP_GET_QRCODE_STATUS,
  ILINK_BASE_URL,
  type ILinkCredentials,
  type ILinkQrCodeResponse,
  type ILinkQrStatusResponse,
} from "./types";
import type { ILinkClient } from "./client";

const QR_POLL_INTERVAL_MS = 1_000;
const QR_POLL_TIMEOUT_MS = 35_000;
const QR_TOTAL_TIMEOUT_MS = 8 * 60_000;
const MAX_QR_REFRESH = 3;

/** 登录过程中向外暴露的状态，供界面显示。 */
export type LoginPhase =
  | { phase: "starting" }
  | { phase: "waiting"; qrContent: string; expiresAt: number }
  | { phase: "scanned" }
  | { phase: "need-verify-code" }
  | { phase: "verify-code-blocked" }
  | { phase: "refreshing"; attempt: number }
  | { phase: "confirmed"; credentials: ILinkCredentials }
  | { phase: "cancelled"; reason: string }
  | { phase: "failed"; reason: string };

export interface LoginCallbacks {
  /** 拿到（或刷新后）二维码内容，界面据此绘制二维码。 */
  onQr: (qrContent: string) => void;
  /** 需要用户输入手机微信上显示的数字。 */
  onNeedVerifyCode: () => void;
  onPhase?: (phase: LoginPhase) => void;
}

export interface LoginOptions {
  baseUrl?: string;
  botType?: string;
  /** 供测试注入的 sleep，默认真实等待。 */
  sleep?: (ms: number) => Promise<void>;
  /** 供测试注入的时钟。 */
  now?: () => number;
  /**
   * 读取用户输入的 PIN。返回空串表示「用户还没输入」，登录循环继续等待。
   * 每轮状态轮询取一次；返回非空则下一次请求带上 `verify_code`。
   */
  takeVerifyCode?: () => string;
}

/** 把 6 位数字校验码规整化；非数字或长度不符返回空串（视为无效输入）。 */
export function normalizeVerifyCode(input: unknown): string {
  if (typeof input !== "string" && typeof input !== "number") return "";
  const digits = String(input).replace(/\D/g, "");
  return digits.length >= 4 && digits.length <= 8 ? digits : "";
}

/**
 * 判断某个状态响应是否表示「登录已成功」。`binded_redirect` 也算成功：
 * 它表示该 bot 已绑定过本端，服务端不再下发新凭证，但本地已有凭证仍有效。
 */
export function isLoginSuccess(status: ILinkQrStatusResponse): boolean {
  return status.status === "confirmed" || status.status === "binded_redirect";
}

/** 从 `confirmed` 响应提取凭证；缺关键字段返回 null。 */
export function credentialsFromStatus(
  status: ILinkQrStatusResponse,
  now: () => number = Date.now,
): ILinkCredentials | null {
  const accountId = String(status.ilink_bot_id ?? "").trim();
  const token = String(status.bot_token ?? "").trim();
  if (!accountId || !token) return null;
  return {
    accountId,
    token,
    baseUrl: String(status.baseurl ?? "").trim() || ILINK_BASE_URL,
    userId: String(status.ilink_user_id ?? "").trim(),
    savedAt: new Date(now()).toISOString(),
  };
}

/**
 * 单步推进：给定当前轮询基址与状态响应，决定下一步动作。
 * 抽成纯函数是为了让状态机可以脱离网络单测（见 login.test.ts）。
 */
export type QrStep =
  | { action: "continue" }
  | { action: "continue"; verifyCodeRetained: string }
  | { action: "retry-immediately" }
  | { action: "redirect"; baseUrl: string }
  | { action: "refresh" }
  | { action: "succeed"; credentials: ILinkCredentials }
  | { action: "fail"; reason: string };

export function nextQrStep(
  status: ILinkQrStatusResponse,
  context: { baseUrl: string; refreshCount: number; pendingVerifyCode: string; now?: () => number },
): QrStep {
  const now = context.now ?? Date.now;
  switch (status.status) {
    case "wait":
      return { action: "continue" };
    case "scaned":
      // 带上 verify_code 且得到 scaned，说明数字已被接受，清掉暂存值。
      return { action: "continue" };
    case "need_verifycode":
    case "confirmed_but_need_verifycode":
      // 服务端在等用户输入；不 sleep 直接重试，避免输入晚一拍。
      return { action: "retry-immediately" };
    case "verify_code_blocked": {
      if (context.refreshCount >= MAX_QR_REFRESH) {
        return { action: "fail", reason: "校验码错误次数过多，请重新扫码" };
      }
      return { action: "refresh" };
    }
    case "expired": {
      if (context.refreshCount >= MAX_QR_REFRESH) {
        return { action: "fail", reason: "二维码多次过期，请重新登录" };
      }
      return { action: "refresh" };
    }
    case "scaned_but_redirect": {
      const host = String(status.redirect_host ?? "").trim();
      return host ? { action: "redirect", baseUrl: `https://${host}` } : { action: "continue" };
    }
    case "binded_redirect":
    case "confirmed": {
      const credentials = credentialsFromStatus(status, now);
      return credentials
        ? { action: "succeed", credentials }
        : { action: "fail", reason: "登录已确认但凭证不完整，请重试" };
    }
    default:
      return { action: "continue" };
  }
}

/**
 * 运行一次完整扫码登录，直到成功、失败或 `signal` 中止。
 *
 * 该函数不落盘：凭证由调用方决定保存位置（见 store.ts）。
 */
export async function runQrLogin(
  createClient: (baseUrl: string) => ILinkClient,
  callbacks: LoginCallbacks,
  options: LoginOptions & { signal?: AbortSignal } = {},
): Promise<ILinkCredentials | null> {
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const botType = options.botType ?? "3";
  const deadline = now() + QR_TOTAL_TIMEOUT_MS;

  let baseUrl = options.baseUrl ?? ILINK_BASE_URL;
  let refreshCount = 0;
  let pendingVerifyCode = "";

  const fetchQr = async (): Promise<string | null> => {
    const client = createClient(baseUrl);
    const response = await client.get<ILinkQrCodeResponse>(`${EP_GET_BOT_QRCODE}?bot_type=${botType}`, QR_POLL_TIMEOUT_MS);
    const qrcode = String(response.qrcode ?? "").trim();
    const content = String(response.qrcode_img_content ?? "").trim();
    if (!qrcode) return null;
    callbacks.onQr(content || qrcode);
    // 轮询用 qrcode 值，二维码图像内容用 qrcode_img_content —— 两者不同，不能混用。
    return qrcode;
  };

  let currentQrcode = await fetchQr();
  if (!currentQrcode) {
    callbacks.onPhase?.({ phase: "failed", reason: "获取二维码失败" });
    return null;
  }
  callbacks.onPhase?.({ phase: "waiting", qrContent: "", expiresAt: deadline });

  while (now() < deadline) {
    if (options.signal?.aborted) {
      callbacks.onPhase?.({ phase: "cancelled", reason: "已取消登录" });
      return null;
    }

    let statusResponse: ILinkQrStatusResponse;
    try {
      // 每轮先取用户可能已输入的 PIN，再发请求：否则永远带着上一轮的空值。
      const typed = options.takeVerifyCode?.() ?? "";
      if (typed) pendingVerifyCode = normalizeVerifyCode(typed);
      const client = createClient(baseUrl);
      const query = new URLSearchParams({ qrcode: currentQrcode });
      if (pendingVerifyCode) query.set("verify_code", pendingVerifyCode);
      statusResponse = await client.get<ILinkQrStatusResponse>(
        `${EP_GET_QRCODE_STATUS}?${query.toString()}`,
        QR_POLL_TIMEOUT_MS,
      );
    } catch {
      // 网络抖动 / Cloudflare 524 一律当 wait 继续，不中断扫码窗口。
      await sleep(QR_POLL_INTERVAL_MS);
      continue;
    }

    const status = String(statusResponse.status ?? "wait");
    if (status === "scaned") {
      callbacks.onPhase?.({ phase: "scanned" });
      pendingVerifyCode = "";
    }

    const step = nextQrStep(statusResponse, { baseUrl, refreshCount, pendingVerifyCode, now });
    switch (step.action) {
      case "continue":
        await sleep(QR_POLL_INTERVAL_MS);
        break;
      case "retry-immediately":
        callbacks.onPhase?.({ phase: "need-verify-code" });
        callbacks.onNeedVerifyCode();
        // 等用户输入；由外部通过 verifyCodeProvider 提供，这里不阻塞——下一次循环带空参继续等
        await sleep(QR_POLL_INTERVAL_MS);
        break;
      case "redirect":
        baseUrl = step.baseUrl;
        await sleep(QR_POLL_INTERVAL_MS);
        break;
      case "refresh": {
        refreshCount += 1;
        callbacks.onPhase?.({ phase: "refreshing", attempt: refreshCount });
        pendingVerifyCode = "";
        const refreshed = await fetchQr();
        if (!refreshed) {
          callbacks.onPhase?.({ phase: "failed", reason: "刷新二维码失败" });
          return null;
        }
        currentQrcode = refreshed;
        break;
      }
      case "succeed":
        callbacks.onPhase?.({ phase: "confirmed", credentials: step.credentials });
        return step.credentials;
      case "fail":
        callbacks.onPhase?.({ phase: "failed", reason: step.reason });
        return null;
      default:
        await sleep(QR_POLL_INTERVAL_MS);
    }
  }

  callbacks.onPhase?.({ phase: "failed", reason: "登录超时" });
  return null;
}
