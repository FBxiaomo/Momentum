import { Toggle } from "../ui/Toggle";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { ChannelCard } from "./ChannelCard";

/**
 * 微信 ClawBot 通道面板（挂在「连接手机」浮层里，与手机 App / 浏览器并列第三条通道）。
 *
 * 设计要点：
 * - 与其他方式共用同一张卡片：图标、名称、一句说明与一个操作；账号 ID 等参数不展示。
 * - 未登录时只显示「扫码登录」，不提前展示开关——没有凭证的「已开启」是假状态。
 * - 二维码直接用项目已有的 `qrcode` 依赖把 `qrcode_img_content` 画出来；
 *   该字段是文本/URL，不是图片，不能塞进 <img>。
 * - PIN 输入是必做项：新版微信会要求输入手机上的数字，缺这一步会永远卡在登录中。
 */

type Status = Awaited<ReturnType<typeof window.electronAPI.wechat.getStatus>>;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

export function WechatChannelSection(): JSX.Element {
  useUiLocale();
  const [status, setStatus] = useState<Status | null>(null);
  const [qrImage, setQrImage] = useState("");
  const [verifyCode, setVerifyCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const applyStatus = useCallback((next: Status) => {
    setStatus(next);
    if (next.login.state === "need-verify-code") setVerifyCode("");
  }, []);

  useEffect(() => {
    const wechatApi = window.electronAPI?.wechat;
    if (!wechatApi) {
      setError(uiText("ui.Mlin.restartRequired"));
      return;
    }
    void wechatApi.getStatus().then(applyStatus).catch((e) => setError(message(e)));
    const off = wechatApi.onStatusChanged(applyStatus);
    return () => off();
  }, [applyStatus]);

  // 二维码内容可能变化（过期换码），重新编码成 dataURL 供 <img> 渲染
  const qrContent = status?.login.state === "waiting" ? status.login.qrContent : "";
  useEffect(() => {
    if (!qrContent) {
      setQrImage("");
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(qrContent, { width: 220, margin: 1, errorCorrectionLevel: "L" })
      .then((url) => { if (!cancelled) setQrImage(url); })
      .catch(() => { if (!cancelled) setQrImage(""); });
    return () => { cancelled = true; };
  }, [qrContent]);

  const run = useCallback(async (action: () => Promise<Status>) => {
    setBusy(true);
    setError("");
    try {
      applyStatus(await action());
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }, [applyStatus]);

  const login = status?.login;
  const loggedIn = (status?.accounts.length ?? 0) > 0;
  const loginInProgress = login?.state === "waiting" || login?.state === "scanned"
    || login?.state === "need-verify-code" || login?.state === "refreshing";
  const showLoginPanel = !loggedIn && !!status && (loginInProgress || login?.state === "failed");

  const statusMeta = status && status.hasCredentials
    ? status.connected
      ? uiText("ui.WechatChannel.connected")
      : status.enabled
        ? uiText("ui.WechatChannel.connecting")
        : uiText("ui.WechatChannel.disabled")
    : undefined;
  const statusTone = status?.connected ? "success" : status?.enabled ? "accent" : "muted";

  return (
    <section className="shrink-0 space-y-2">
      <ChannelCard
        icon="wechat"
        title={uiText("ui.WechatChannel.title")}
        description={uiText("ui.WechatChannel.description")}
        status={statusMeta}
        statusTone={statusTone}
        trailing={
          !status ? undefined
          : !status.hasCredentials ? (
            loginInProgress ? (
              <button
                type="button"
                className="text-[length:var(--text-2xs)] text-text-secondary hover:text-text-primary transition-colors shrink-0"
                disabled={busy}
                onClick={() => void run(() => window.electronAPI.wechat.cancelLogin())}
              >
                {uiText("ui.WechatChannel.cancel")}
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || status.loggingIn}
                onClick={() => void run(() => window.electronAPI.wechat.startLogin())}
                className="text-[length:var(--text-2xs)] px-2.5 py-1 rounded-[var(--radius-lg)] btn-accent shrink-0"
              >
                {status.loggingIn ? uiText("ui.WechatChannel.loggingIn") : uiText("ui.WechatChannel.startLogin")}
              </button>
            )
          ) : (
            <Toggle
              ariaLabel={uiText("ui.WechatChannel.enableLabel")}
              checked={status.enabled}
              onChange={(value) => void run(() => window.electronAPI.wechat.setEnabled(value))}
              disabled={!status || !status.hasCredentials || busy}
            />
          )
        }
      >
        {loggedIn && (
          <div className="flex items-center justify-end pt-2 border-t border-divider">
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => window.electronAPI.wechat.logout())}
              className="text-[length:var(--text-2xs)] text-text-secondary hover:text-danger transition-colors shrink-0 disabled:opacity-50"
            >
              {uiText("ui.WechatChannel.logout")}
            </button>
          </div>
        )}
      </ChannelCard>

      {/* 扫码登录：二维码、确认状态与手机数字校验 */}
      {showLoginPanel && (
        <div className="rounded-[var(--radius-lg)] border border-border bg-surface px-3 py-3 space-y-2">
          {login?.state === "waiting" && qrImage && (
            <div className="flex flex-col items-center gap-1.5">
              <img
                src={qrImage}
                width={220}
                height={220}
                alt={uiText("ui.WechatChannel.qrAlt")}
                className="rounded-[var(--radius-lg)] bg-white p-1"
              />
              <div className="text-[length:var(--text-2xs)] text-text-muted text-center">{uiText("ui.WechatChannel.scanHint")}</div>
            </div>
          )}
          {login?.state === "waiting" && !qrImage && (
            <div className="text-[length:var(--text-2xs)] text-text-muted text-center py-6">{uiText("ui.WechatChannel.loggingIn")}</div>
          )}
          {login?.state === "scanned" && (
            <div className="text-[length:var(--text-2xs)] text-text-secondary text-center py-2">{uiText("ui.WechatChannel.scanned")}</div>
          )}
          {login?.state === "refreshing" && (
            <div className="text-[length:var(--text-2xs)] text-text-secondary text-center py-2">
              {uiText("ui.WechatChannel.refreshing", { v0: login.attempt })}
            </div>
          )}
          {login?.state === "need-verify-code" && (
            <div className="flex items-center gap-1.5">
              <input
                className="flex-1 min-w-0 px-1.5 py-1 rounded-[var(--radius-lg)] bg-surface-alt border border-border text-[length:var(--text-2xs)] tabular-nums text-text-primary"
                inputMode="numeric"
                autoFocus
                aria-label={uiText("ui.WechatChannel.verifyCodeLabel")}
                placeholder={uiText("ui.WechatChannel.verifyCodePlaceholder")}
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value)}
              />
              <button
                type="button"
                className="px-2 py-1 rounded-[var(--radius-lg)] bg-accent text-surface text-[length:var(--text-2xs)] shrink-0"
                onClick={() => void run(() => window.electronAPI.wechat.submitVerifyCode(verifyCode))}
              >
                {uiText("ui.WechatChannel.submitVerifyCode")}
              </button>
            </div>
          )}
          {login?.state === "failed" && (
            <div className="text-[length:var(--text-11)] text-danger text-center">{login.reason}</div>
          )}
        </div>
      )}

      {status?.lastError && <div className="text-[length:var(--text-11)] text-danger px-1">{status.lastError}</div>}
      {error && <div className="text-[length:var(--text-11)] text-danger px-1">{error}</div>}
    </section>
  );
}
