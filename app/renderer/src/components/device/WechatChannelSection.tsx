import { Toggle } from "../ui/Toggle";
import { uiText, useUiLocale } from "../../lib/i18n";
import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";

/**
 * 微信 ClawBot 通道面板（挂在「连接手机」浮层里，与手机 App / 浏览器并列第三条通道）。
 *
 * 设计要点：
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

  return (
    <section className="shrink-0 space-y-2">
      <div className="rounded-[var(--radius-lg)] border border-border bg-surface-alt px-3 py-2 space-y-2">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-xs text-text-primary">{uiText("ui.WechatChannel.title")}</div>
            <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5 truncate">
              {!status
                ? uiText("ui.MobileWebTab.loading")
                : !status.hasCredentials
                  ? uiText("ui.WechatChannel.notLoggedIn")
                  : status.connected
                    ? uiText("ui.WechatChannel.connected")
                    : status.enabled
                      ? uiText("ui.WechatChannel.connecting")
                      : uiText("ui.WechatChannel.disabled")}
            </div>
          </div>
          <Toggle
            ariaLabel={uiText("ui.WechatChannel.enableLabel")}
            checked={status?.enabled ?? false}
            onChange={(value) => void run(() => window.electronAPI.wechat.setEnabled(value))}
            disabled={!status || !status.hasCredentials || busy}
          />
        </div>

        {/* 未登录：扫码入口 */}
        {status && !status.hasCredentials && (
          <>
            <div className="h-px bg-divider" />
            {login?.state === "waiting" && qrImage ? (
              <div className="flex flex-col items-center gap-1.5 py-1">
                <img src={qrImage} width={220} height={220} alt={uiText("ui.WechatChannel.qrAlt")} className="rounded-[var(--radius-lg)] bg-white p-1" />
                <div className="text-[length:var(--text-2xs)] text-text-muted text-center">{uiText("ui.WechatChannel.scanHint")}</div>
                <button type="button" className="text-[length:var(--text-2xs)] text-text-secondary hover:text-text-primary" onClick={() => void run(() => window.electronAPI.wechat.cancelLogin())}>
                  {uiText("ui.WechatChannel.cancel")}
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5 py-1">
                <div className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.WechatChannel.description")}</div>
                <button
                  type="button"
                  disabled={busy || status.loggingIn}
                  onClick={() => void run(() => window.electronAPI.wechat.startLogin())}
                  className="self-start px-2.5 py-1 rounded-[var(--radius-lg)] bg-accent text-surface text-[length:var(--text-2xs)] disabled:opacity-50"
                >
                  {status.loggingIn ? uiText("ui.WechatChannel.loggingIn") : uiText("ui.WechatChannel.startLogin")}
                </button>
                {login?.state === "scanned" && <div className="text-[length:var(--text-2xs)] text-text-secondary">{uiText("ui.WechatChannel.scanned")}</div>}
                {login?.state === "refreshing" && <div className="text-[length:var(--text-2xs)] text-text-secondary">{uiText("ui.WechatChannel.refreshing", { v0: login.attempt })}</div>}
              </div>
            )}

            {/* PIN 输入：缺这一步新版微信会永远卡在登录中 */}
            {login?.state === "need-verify-code" && (
              <div className="flex items-center gap-1.5">
                <input
                  className="flex-1 min-w-0 px-1.5 py-1 rounded-[var(--radius-lg)] bg-surface border border-border text-[length:var(--text-2xs)] tabular-nums text-text-primary"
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

            {login?.state === "failed" && <div className="text-[length:var(--text-11)] text-danger">{login.reason}</div>}
          </>
        )}

        {/* 已登录：账号与退出 */}
        {loggedIn && (
          <>
            <div className="h-px bg-divider" />
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[length:var(--text-2xs)] text-text-muted truncate">
                  {uiText("ui.WechatChannel.accountLabel")} {status?.accountId ?? ""}
                </div>
                {status?.lastInboundAt ? (
                  <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5 truncate">
                    {uiText("ui.WechatChannel.lastMessageAt")} {new Date(status.lastInboundAt).toLocaleTimeString()}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(() => window.electronAPI.wechat.logout())}
                className="text-[length:var(--text-2xs)] text-text-secondary hover:text-danger shrink-0 disabled:opacity-50"
              >
                {uiText("ui.WechatChannel.logout")}
              </button>
            </div>
          </>
        )}

        {status?.lastError && <div className="text-[length:var(--text-11)] text-danger">{status.lastError}</div>}
        {error && <div className="text-[length:var(--text-11)] text-danger">{error}</div>}
      </div>
    </section>
  );
}
