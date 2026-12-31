import { Toggle } from "../ui/Toggle";
import { appText, uiText, useUiLocale } from "../../lib/i18n";
import { confirmDialog } from "../ui/ConfirmDialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { nextQrKind, type QrKind } from "./qr-kind";
import { formatPairCode } from "./pair-code";
import { ChannelCard } from "./ChannelCard";

type Status = Awaited<ReturnType<typeof window.electronAPI.mobileWeb.getStatus>>;
type AppStatus = Awaited<ReturnType<typeof window.electronAPI.mobileTerminal.getStatus>>;
type Device = Awaited<ReturnType<typeof window.electronAPI.mobileTerminal.listDevices>>[number];

interface QrPair {
  appQr: string;
  legacyQr?: string;
  appManual?: { address: string; code: string };
  webQr: string;
  webUrl: string;
  expiresAt: number;
  /** 生成时的浏览器端口（HTTP 页与 webUrl 里的那个） */
  port: number;
  /** 生成时的 App 端口（二维码里 p= 的那个，与浏览器端口无关） */
  appPort: number;
  /** 浏览器配对短码：手输/复制用，和二维码里的是同一个 */
  webCode: string;
  host: string;
}

function relativeTime(timestamp: number): string {
  const diff = Math.max(0, Date.now() - timestamp);
  if (diff < 60_000) return uiText("ui.DevicePanel.justNow");
  if (diff < 3_600_000) return uiText("ui.DevicePanel.minutesAgo", { v0: Math.floor(diff / 60_000) });
  if (diff < 86_400_000) return uiText("ui.DevicePanel.hoursAgo", { v0: Math.floor(diff / 3_600_000) });
  return uiText("ui.DevicePanel.daysAgo", { v0: Math.floor(diff / 86_400_000) });
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/**
 * 工具箱「连接手机」面板：手机 App 与浏览器两条连接方式合一。
 * - 默认只展示两张方式卡片，端口、地址、配对码等参数收进「高级设置」。
 * - 点击「扫码连接」才按需开启对应通道并展示二维码（公网 340px，其余 220px）。
 * - 二维码各用一份独立 offer（服务端 token 一次性消费），关闭即释放端口。
 */
export function MobileTerminalSection(): JSX.Element {
  useUiLocale();
  const [status, setStatus] = useState<Status | null>(null);
  const [appStatus, setAppStatus] = useState<AppStatus | null>(null);
  // 事件回调里要读最新值（status-changed 订阅是挂载时建的），用 ref 避开闭包快照
  const appStatusRef = useRef<AppStatus | null>(null);
  /**
   * 上次回填到输入框的端口值。
   * `devices-changed` / `pair-requests-changed` / `status-changed` 都会触发 applyAppStatus，
   * 无条件 setState 会把用户正在输入的端口冲掉（配对请求一来，输入框内容就没了）。
   * 只在端口真的变化时才回填，既保住编辑中的内容，也不会丢掉外部改端口的同步。
   */
  const appPortRef = useRef<number | null>(null);
  const applyAppStatus = useCallback((next: AppStatus) => {
    appStatusRef.current = next;
    setAppStatus(next);
    if (appPortRef.current !== next.port) {
      appPortRef.current = next.port;
      setAppPortInput(String(next.port));
    }
  }, []);
  const [error, setError] = useState("");
  // 端口跟各自的开关放在一起，两条通道互不影响（改端口后已配对的设备都要重连，见提示）
  const [appPortInput, setAppPortInput] = useState("");
  const [webPortInput, setWebPortInput] = useState("");
  const [appPortError, setAppPortError] = useState(false);
  const [webPortError, setWebPortError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [pairs, setPairs] = useState<QrPair | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [qrKind, setQrKind] = useState<QrKind>("web");
  const [showQr, setShowQr] = useState(false);
  const [enabling, setEnabling] = useState<QrKind | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [host, setHost] = useState("");
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [devices, setDevices] = useState<Device[]>([]);
  /** 正在改名的设备（内联输入）：设备名是配对时写死的，iOS 又只能拿到型号，得给个改的口子 */
  const [renaming, setRenaming] = useState<{ id: string; value: string } | null>(null);
  const creatingRef = useRef(false);
  const hostRef = useRef("");
  const copiedTimer = useRef<number | null>(null);

  const webPortRef = useRef<number | null>(null);
  const applyStatus = useCallback((s: Status) => {
    setStatus(s);
    if (webPortRef.current !== s.port) {
      webPortRef.current = s.port;
      setWebPortInput(String(s.port));
    }
    const nextHost = s.lanAddresses.includes(hostRef.current) ? hostRef.current : (s.lanAddresses[0] ?? "");
    hostRef.current = nextHost;
    setHost(nextHost);
  }, []);

  const loadDevices = useCallback(async () => {
    try {
      // 待确认请求由窗口级弹窗自己订阅（面板关着也要能弹），这里只管已配对设备
      setDevices(await window.electronAPI.mobileTerminal.listDevices());
    } catch { /* 保留上一次结果 */ }
  }, []);

  const refreshOffers = useCallback(async (s: Status, targetHost: string, appEnabled: boolean) => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setError("");
    try {
      const opts = { width: 220, margin: 1, errorCorrectionLevel: "L" } as const;
      // 两条通道各自成码、各自兜错：App 通道取不到局域网地址时，不该连带把浏览器二维码也弄没。
      // 通道关着就不生成对应码：createPairingOffer 会顺带 ensureStarted()，
      // 关掉开关却因为「刷新二维码」把 47778 又听起来，等于开关没生效。
      let appQr: { qr: string; expiresAt: number; legacyQr?: string } | null = null;
      let appManual: QrPair["appManual"];
      let appError = "";
      if (appEnabled) {
        try {
          const offer = await window.electronAPI.mobileTerminal.createOffer(hostRef.current || undefined);
          const params = new URL(offer.uri).searchParams;
          const relay = params.has("r");
          const options = relay ? { ...opts, width: 720, margin: 4 } : opts;
          appQr = { qr: await QRCode.toDataURL(offer.uri, options), expiresAt: offer.expiresAt };
          if (offer.legacyUri) {
            appQr.legacyQr = await QRCode.toDataURL(offer.legacyUri, options).catch(() => undefined);
          }
          const code = params.get("c");
          if (!relay && params.get("h") && params.get("p") && code && /^[A-Z2-9]{6}$/.test(code)) {
            appManual = { address: `${params.get("h")}:${params.get("p")}`, code };
          }
        } catch (e) {
          appError = message(e);
        }
      }
      let expiresAt = appQr?.expiresAt ?? 0;
      let webQr = "";
      let webUrl = "";
      let webCode = "";
      let webError = "";
      const urlHost = targetHost || s.lanAddresses[0] || "";
      if (s.enabled && s.running && s.lanAddresses.length > 0) {
        // Web 二维码只带 10 位短码：桌面端另起一份独立 offer 登记短码表，
        // 浏览器同源 fetch('/pair/<code>.json') 取配对材料。
        try {
          const link = await window.electronAPI.mobileWeb.createPairLink();
          webCode = link.code;
          webUrl = `http://${urlHost}:${s.port}/#p=${link.code}`;
          webQr = await QRCode.toDataURL(webUrl, opts);
          expiresAt = expiresAt ? Math.min(expiresAt, link.expiresAt) : link.expiresAt;
        } catch (e) {
          webError = message(e);
        }
      }
      setPairs(expiresAt
        ? {
            appQr: appQr?.qr ?? "", legacyQr: appQr?.legacyQr, appManual, webQr, webUrl, webCode, expiresAt,
            port: s.port, appPort: appStatusRef.current?.port ?? 0, host: urlHost,
          }
        : null);
      setError(appError || webError);
      setNow(Date.now());
    } catch (e) {
      // 生成失败时清掉旧码：留着上一轮的码，用户会以为它对应现在的端口/地址，
      // 扫下去连不上还找不到原因。
      setPairs(null);
      setError(message(e));
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  }, []);

  const loadStatus = useCallback(async () => {
    try {
      const [s, app] = await Promise.all([
        window.electronAPI.mobileWeb.getStatus(),
        window.electronAPI.mobileTerminal.getStatus(),
      ]);
      applyStatus(s);
      applyAppStatus(app);
      await refreshOffers(s, hostRef.current, app.enabled);
    } catch (e) {
      setError(message(e));
    }
  }, [applyStatus, refreshOffers]);

  useEffect(() => {
    void loadStatus();
    void loadDevices();
    const offStatus = window.electronAPI.mobileWeb.onStatusChanged((s) => {
      applyStatus(s);
      void refreshOffers(s, hostRef.current, appStatusRef.current?.enabled ?? false);
    });
    const offChanged = window.electronAPI.mobileTerminal.onChanged(() => {
      void loadDevices();
      void window.electronAPI.mobileTerminal.getStatus().then(applyAppStatus).catch(() => undefined);
    });
    const offPair = window.electronAPI.mobileTerminal.onPairRequest(() => void loadDevices());
    const offError = window.electronAPI.mobileTerminal.onError(({ message: msg }) => setError(msg));
    return () => {
      offStatus(); offChanged(); offPair(); offError();
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
    };
  }, [loadStatus, loadDevices, applyStatus, refreshOffers]);

  useEffect(() => {
    if (!pairs) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [pairs]);

  const secondsLeft = useMemo(() => pairs ? Math.max(0, Math.ceil((pairs.expiresAt - now) / 1_000)) : 0, [pairs, now]);

  /** 两个开关共用同一条页签规则（见 qr-kind.ts）：打开即切过去，关掉正看着的那条才退走。 */
  const syncQrKindAfterToggle = (toggled: QrKind, enabled: boolean, otherEnabled: boolean): void => {
    if (enabled) {
      setQrKind(toggled);
      setShowQr(true);
      return;
    }
    setQrKind((current) => nextQrKind(current, toggled, enabled, otherEnabled));
    if (!otherEnabled) setShowQr(false);
  };

  /** 点击方式卡片：通道未开启时先开启，再展示二维码。 */
  const openQr = async (kind: QrKind): Promise<void> => {
    if (kind === "app" && !appStatus) return;
    if (kind === "web" && !status) return;
    setError("");
    setQrKind(kind);
    setShowQr(true);
    if (kind === "app") {
      if (!appStatus?.enabled) {
        setEnabling("app");
        try {
          const next = await window.electronAPI.mobileTerminal.setEnabled(true);
          applyAppStatus(next);
          const web = status ?? await window.electronAPI.mobileWeb.getStatus();
          await refreshOffers(web, hostRef.current, next.enabled);
        } catch (e) {
          setError(message(e));
          setShowQr(false);
          void loadStatus();
        } finally {
          setEnabling(null);
        }
      } else if (status) {
        await refreshOffers(status, hostRef.current, appStatus.enabled);
      }
      return;
    }
    if (!status) return;
    if (!status.enabled) {
      setEnabling("web");
      try {
        const next = await window.electronAPI.mobileWeb.setEnabled(true);
        applyStatus(next);
        await refreshOffers(next, hostRef.current, appStatusRef.current?.enabled ?? false);
      } catch (e) {
        setError(message(e));
        setShowQr(false);
        void loadStatus();
      } finally {
        setEnabling(null);
      }
    } else {
      await refreshOffers(status, hostRef.current, appStatusRef.current?.enabled ?? false);
    }
  };

  const toggleEnabled = async () => {
    if (!status) return;
    setError("");
    try {
      const next = await window.electronAPI.mobileWeb.setEnabled(!status.enabled);
      applyStatus(next);
      await refreshOffers(next, hostRef.current, appStatusRef.current?.enabled ?? false);
      syncQrKindAfterToggle("web", next.enabled, appStatusRef.current?.enabled ?? false);
    } catch (e) {
      setError(message(e));
      void loadStatus();
    }
  };

  const toggleAppEnabled = async () => {
    if (!appStatus) return;
    setError("");
    try {
      const next = await window.electronAPI.mobileTerminal.setEnabled(!appStatus.enabled);
      applyAppStatus(next);
      const web = status ?? await window.electronAPI.mobileWeb.getStatus();
      await refreshOffers(web, hostRef.current, next.enabled);
      syncQrKindAfterToggle("app", next.enabled, web.enabled);
    } catch (e) {
      setError(message(e));
      void window.electronAPI.mobileTerminal.getStatus().then(applyAppStatus).catch(() => undefined);
    }
  };

  /** 端口提交：Enter 或失焦都走这里；非法值只标红、不打断当前监听。 */
  const applyPort = async (channel: "app" | "web"): Promise<void> => {
    const raw = channel === "app" ? appPortInput : webPortInput;
    const current = channel === "app" ? appStatus?.port : status?.port;
    const port = Number(raw);
    const invalid = !Number.isInteger(port) || port < 1024 || port > 65535;
    if (channel === "app") setAppPortError(invalid); else setWebPortError(invalid);
    if (invalid || port === current) return;
    setError("");
    try {
      if (channel === "app") {
        applyAppStatus(await window.electronAPI.mobileTerminal.setPort(port));
        // 端口变了，二维码里的 p= 也失效：立刻按新端口重建，别等用户手点刷新。
        // 第三个参数读通道状态而不是写死 true——通道关着时改端口不该顺手生成 App 码。
        if (status) await refreshOffers(status, hostRef.current, appStatusRef.current?.enabled ?? false);
      } else {
        const next = await window.electronAPI.mobileWeb.setPort(port);
        applyStatus(next);
        // 浏览器端口也写进了 webUrl，同样要立刻重建
        await refreshOffers(next, hostRef.current, appStatusRef.current?.enabled ?? false);
      }
    } catch (e) {
      setError(message(e));
      void loadStatus();
    }
  };

  const changeHost = (next: string) => {
    hostRef.current = next;
    setHost(next);
    if (status) void refreshOffers(status, next, appStatusRef.current?.enabled ?? false);
  };

  const refreshNow = () => {
    if (!status) return;
    void refreshOffers(status, hostRef.current, appStatusRef.current?.enabled ?? false);
  };

  const closeQr = () => setShowQr(false);

  const copyLink = async () => {
    if (!pairs?.webUrl) return;
    try {
      await navigator.clipboard.writeText(pairs.webUrl);
      setCopied(true);
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 2_000);
    } catch (e) {
      setError(message(e));
    }
  };

  const commitRename = async (): Promise<void> => {
    const target = renaming;
    setRenaming(null);
    const next = target?.value.trim() ?? "";
    if (!target || !next) return;
    try {
      await window.electronAPI.mobileTerminal.rename(target.id, next);
      await loadDevices();
    } catch (e) {
      setError(message(e));
    }
  };

  const revokeMlinChat = async (device: Device) => {
    const ok = await confirmDialog({
      title: uiText("ui.MobileTerminalSection.revokeMlin"),
      message: uiText("ui.MobileTerminalSection.revokeMlinConfirm", { v0: device.name }),
      confirmText: uiText("ui.MobileTerminalSection.revokeMlin"),
      danger: true,
    });
    if (!ok) return;
    setError("");
    try {
      const result = await window.electronAPI.mobileTerminal.revokeMlinChat(device.id, device.pairedAt);
      if (!result.ok) setError(uiText("ui.MobileTerminalSection.mlinChanged"));
    } catch (e) {
      setError(message(e));
    }
    await loadDevices();
  };

  const revokeAllWeb = async () => {
    const webDevices = devices.filter((d) => d.id.startsWith("web-"));
    if (webDevices.length === 0) return;
    const ok = await confirmDialog({
      title: uiText("ui.MobileWebTab.revokeAllTitle"),
      message: uiText("ui.MobileWebTab.revokeConfirm", { v0: webDevices.length }),
      confirmText: uiText("ui.MobileWebTab.revoke"),
      danger: true,
    });
    if (!ok) return;
    try {
      for (const d of webDevices) await window.electronAPI.mobileTerminal.revoke(d.id);
      await loadDevices();
    } catch (e) {
      setError(message(e));
    }
  };

  const appEnabled = appStatus?.enabled ?? false;
  const webEnabled = status?.enabled ?? false;
  // 通道关着就不展示它的码：留着上一轮的码，扫下去只会在 init 被 1008 拒掉，
  // 用户看到的却是「一张好好的二维码」。
  const currentChannelEnabled = qrKind === "web" ? webEnabled : appEnabled;
  const currentQr = pairs && secondsLeft > 0 && currentChannelEnabled
    ? (qrKind === "web" ? pairs.webQr : legacy && pairs.legacyQr ? pairs.legacyQr : pairs.appQr)
    : "";
  const blockedReason = !status ? uiText("ui.MobileWebTab.loading")
    : qrKind === "web" && !webEnabled ? uiText("ui.MobileWebTab.needEnable")
    : qrKind === "web" && !status.running ? uiText("ui.MobileWebTab.notReady")
    : qrKind === "web" && status.lanAddresses.length === 0 ? uiText("ui.MobileWebTab.noLan")
    : qrKind === "app" && !appEnabled ? uiText("ui.MobileWebTab.needEnableApp")
    : "";
  // 只表示「手上的码与当前配置不一致」：端口/地址变了却没重建。改端口后会自动重建，
  // 所以正常情况下它是 false——之前用独立的 portChanged 状态，导致码已经是新的还常驻提示刷新。
  const qrStale = pairs !== null && status !== null
    && (pairs.port !== status.port
      || pairs.appPort !== (appStatus?.port ?? 0)
      || pairs.host !== host);
  const appStatusLabel = !appStatus
    ? uiText("ui.MobileWebTab.loading")
    : !appStatus.enabled
      ? uiText("ui.MobileTerminalSection.channelOff")
      : appStatus.running
        ? `${uiText("ui.MobileWebTab.running")} · ${uiText("ui.MobileTerminalSection.devicesOnline", { v0: appStatus.online })}`
        : uiText("ui.MobileWebTab.stopped");
  const webStatusLabel = !status
    ? uiText("ui.MobileWebTab.loading")
    : !status.enabled
      ? uiText("ui.MobileTerminalSection.channelOff")
      : status.running
        ? `${uiText("ui.MobileWebTab.running")} · ${uiText("ui.MobileWebTab.onlineWeb", { v0: status.onlineWebDevices })}`
        : uiText("ui.MobileWebTab.stopped");

  return (
    <section className="shrink-0 space-y-2">
      {/* 两张方式卡片：默认只给名称、一句说明和一个操作 */}
      <div className="space-y-2">
        <ChannelCard
          icon="phone"
          title={uiText("ui.MobileTerminalSection.appChannel")}
          description={uiText("ui.MobileTerminalSection.appDescription")}
          status={appStatus?.online ? uiText("ui.MobileTerminalSection.connected") : appEnabled ? uiText("ui.MobileTerminalSection.enabled") : undefined}
          statusTone={appStatus?.online ? "success" : "accent"}
          trailing={(
            <button
              type="button"
              className="text-[length:var(--text-2xs)] px-2.5 py-1 rounded-[var(--radius-lg)] btn-accent shrink-0"
              disabled={!appStatus || enabling === "app"}
              onClick={() => void openQr("app")}
            >
              {enabling === "app"
                ? uiText("ui.MobileTerminalSection.starting")
                : appEnabled
                  ? uiText("ui.MobileTerminalSection.showQr")
                  : uiText("ui.MobileTerminalSection.connectAction")}
            </button>
          )}
        />
        <ChannelCard
          icon="browser"
          title={uiText("ui.MobileTerminalSection.webChannel")}
          description={uiText("ui.MobileTerminalSection.webDescription")}
          status={status?.onlineWebDevices ? uiText("ui.MobileTerminalSection.connected") : webEnabled ? uiText("ui.MobileTerminalSection.enabled") : undefined}
          statusTone={status?.onlineWebDevices ? "success" : "accent"}
          trailing={(
            <button
              type="button"
              className="text-[length:var(--text-2xs)] px-2.5 py-1 rounded-[var(--radius-lg)] btn-accent shrink-0"
              disabled={!status || enabling === "web"}
              onClick={() => void openQr("web")}
            >
              {enabling === "web"
                ? uiText("ui.MobileTerminalSection.starting")
                : webEnabled
                  ? uiText("ui.MobileTerminalSection.showQr")
                  : uiText("ui.MobileTerminalSection.connectAction")}
            </button>
          )}
        />
      </div>

      {/* 二维码：一次只显示当前方式的一张 220px 大图 */}
      {showQr && status && (
        <div className="rounded-[var(--radius-lg)] border border-border bg-surface px-3 py-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-primary">
              {qrKind === "web" ? uiText("ui.MobileTerminalSection.webChannel") : uiText("ui.MobileTerminalSection.appChannel")}
            </span>
            <button
              type="button"
              className="text-[length:var(--text-2xs)] text-text-secondary hover:text-text-primary transition-colors"
              onClick={closeQr}
            >
              {uiText("ui.MobileTerminalSection.closeQr")}
            </button>
          </div>
          {qrStale && (
            <div className="rounded-[var(--radius-lg)] bg-accent-soft px-2.5 py-1.5 text-[length:var(--text-11)] text-text-secondary">
              {uiText("ui.MobileWebTab.portChangedHint")}
            </div>
          )}
          {currentQr ? (
            <>
              <div className="flex flex-col items-center">
                <img
                  src={currentQr}
                  alt={qrKind === "web" ? uiText("ui.MobileWebTab.qrAltWeb") : uiText("ui.MobileWebTab.qrAltApp")}
                  className={qrKind === "app" && !pairs?.appManual ? "w-[340px] max-w-full aspect-square rounded-md" : "w-[220px] h-[220px] rounded-md"}
                />
                <div className="text-[length:var(--text-2xs)] text-text-secondary mt-2 text-center">
                  {qrKind === "web" ? uiText("ui.MobileWebTab.webQrHint") : uiText("ui.MobileWebTab.appQrHint")}
                </div>
                {qrKind === "app" && pairs?.legacyQr && (
                  <button type="button" className="mt-2 text-xs text-text-secondary underline" onClick={() => setLegacy(value => !value)}>
                    {legacy ? uiText("ui.MobileWebTab.compactQr") : uiText("ui.MobileWebTab.legacyQr")}
                  </button>
                )}
                {qrKind === "app" && !qrStale && pairs?.appManual && (
                  <details className="mt-2 text-center text-xs text-text-secondary">
                    <summary className="cursor-pointer">{uiText("ui.MobileWebTab.pairCodeLabel")}</summary>
                    <div className="select-text font-mono mt-1">{pairs.appManual.address}</div>
                    <strong className="select-text font-mono tracking-widest">{pairs.appManual.code}</strong>
                  </details>
                )}
                <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5">
                  {uiText("ui.MobileWebTab.expiresIn", { v0: secondsLeft })}
                </div>
              </div>
              <button
                type="button"
                className="w-full px-2 py-1 text-[length:var(--text-2xs)] rounded-[var(--radius-choice)] bg-surface-hover text-text-secondary transition-colors disabled:opacity-50"
                disabled={creating}
                onClick={refreshNow}
              >
                {creating ? uiText("ui.MobileWebTab.refreshing") : uiText("ui.MobileWebTab.refresh")}
              </button>
            </>
          ) : (
            <div className="flex flex-col items-center gap-2 py-5">
              <div className="text-[length:var(--text-2xs)] text-text-muted text-center">
                {creating ? uiText("ui.MobileWebTab.refreshing") : blockedReason || uiText("ui.MobileWebTab.expired")}
              </div>
              {!creating && currentChannelEnabled && (
                <button
                  type="button"
                  className="text-[length:var(--text-2xs)] px-2.5 py-1 rounded-[var(--radius-lg)] btn-accent"
                  onClick={refreshNow}
                >
                  {uiText("ui.MobileWebTab.refresh")}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 已配对设备：只在有设备时出现 */}
      {devices.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <span className="text-xs font-medium text-text-secondary">{uiText("ui.MobileWebTab.devicesTitle")}</span>
          </div>
          {devices.map((device) => (
            <div key={device.id} className="flex items-center gap-2.5 rounded-[var(--radius-lg)] border border-border bg-surface px-3 py-2.5">
              <span className={`w-2 h-2 rounded-full ${device.online ? "bg-success" : "bg-text-muted/40"}`} />
              <div className="min-w-0 flex-1">
                {renaming?.id === device.id ? (
                  <input
                    autoFocus
                    maxLength={40}
                    value={renaming.value}
                    onChange={(e) => setRenaming({ id: device.id, value: e.target.value })}
                    onBlur={() => void commitRename()}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void commitRename();
                      if (e.key === "Escape") setRenaming(null);
                    }}
                    className="w-full px-1.5 py-0.5 rounded-[var(--radius-lg)] bg-surface-alt border border-border text-text-primary text-xs"
                  />
                ) : (
                  <div className="text-xs text-text-primary truncate">
                    {device.name}
                    <span className="text-[length:var(--text-2xs)] text-text-muted ml-1.5">
                      {device.id.startsWith("web-") ? uiText("ui.MobileWebTab.deviceBrowser") : uiText("ui.MobileWebTab.deviceApp")}
                    </span>
                  </div>
                )}
                <div className="text-[length:var(--text-2xs)] text-text-muted">
                  {device.online ? uiText("ui.MobileWebTab.online") : uiText("ui.DevicePanel.offline", { v0: relativeTime(device.lastSeen) })}
                </div>
                {!device.id.startsWith("web-") && (
                  <div className="flex flex-wrap gap-x-2 text-[length:var(--text-2xs)] text-text-muted">
                    {device.mlinChatAuthorized ? <>
                      <span>{uiText("ui.MobileTerminalSection.mlinGranted")}</span>
                      <button type="button" className="text-text-secondary hover:text-danger underline"
                        onClick={() => void revokeMlinChat(device)}>
                        {uiText("ui.MobileTerminalSection.revokeMlin")}
                      </button>
                    </> : uiText("ui.MobileTerminalSection.mlinDenied")}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="text-[length:var(--text-2xs)] text-text-secondary hover:text-text-primary shrink-0 transition-colors"
                onClick={() => setRenaming({ id: device.id, value: device.name })}
              >
                {uiText("ui.MobileWebTab.renameDevice")}
              </button>
              <button
                type="button"
                className="text-[length:var(--text-2xs)] text-text-secondary hover:text-danger shrink-0 transition-colors"
                onClick={() => {
                  void (async () => {
                    const ok = await confirmDialog({
                      title: uiText("ui.MobileWebTab.revokeTitle"),
                      message: uiText("ui.MobileTerminalSection.unpair", { v0: device.name }),
                      confirmText: uiText("ui.MobileWebTab.revoke"),
                      danger: true,
                    });
                    if (!ok) return;
                    await window.electronAPI.mobileTerminal.revoke(device.id);
                    await loadDevices();
                  })();
                }}
              >
                {uiText("ui.MobileWebTab.revoke")}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* 高级设置：端口、开关、扫码地址与手动配对码，默认收起 */}
      <div>
        <button
          type="button"
          className="w-full flex items-center justify-between px-1 py-1.5 rounded-[var(--radius-lg)] hover:bg-surface-hover transition-colors text-[length:var(--text-2xs)] text-text-secondary"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          <span>{uiText("ui.MobileTerminalSection.advanced")}</span>
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`transition-transform duration-spatial-fast ease-spatial-fast ${advancedOpen ? "rotate-180" : ""}`}
            aria-hidden="true"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </button>
        <div className="md-fold" inert={!advancedOpen}>
          <div>
            <div className="space-y-3 pt-1">
              {/* 两条通道：端口与开关放在一起，各管各的（关掉即释放端口） */}
              <div className="rounded-[var(--radius-lg)] border border-border bg-surface-alt px-3 py-2 space-y-2">
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-text-primary">{uiText("ui.MobileTerminalSection.appChannel")}</div>
                    <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5 truncate">{appStatusLabel}</div>
                  </div>
                  <input
                    className={`w-[64px] px-1.5 py-1 rounded-[var(--radius-lg)] bg-surface border text-center text-[length:var(--text-2xs)] tabular-nums shrink-0 ${appPortError ? "border-danger text-danger" : "border-border text-text-primary"}`}
                    inputMode="numeric"
                    aria-label={`${uiText("ui.MobileTerminalSection.appChannel")} ${uiText("ui.MobileWebTab.portLabel")}`}
                    value={appPortInput}
                    onChange={(e) => { setAppPortInput(e.target.value); setAppPortError(false); }}
                    onBlur={() => void applyPort("app")}
                    onKeyDown={(e) => { if (e.key === "Enter") void applyPort("app"); }}
                  />
                  <Toggle ariaLabel={uiText("ui.MobileTerminalSection.appChannel")} checked={appEnabled} onChange={() => void toggleAppEnabled()} disabled={!appStatus} />
                </div>

                <div className="h-px bg-divider" />

                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs text-text-primary">{uiText("ui.MobileTerminalSection.webChannel")}</div>
                    <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5 truncate">{webStatusLabel}</div>
                  </div>
                  <input
                    className={`w-[64px] px-1.5 py-1 rounded-[var(--radius-lg)] bg-surface border text-center text-[length:var(--text-2xs)] tabular-nums shrink-0 ${webPortError ? "border-danger text-danger" : "border-border text-text-primary"}`}
                    inputMode="numeric"
                    aria-label={`${uiText("ui.MobileTerminalSection.webChannel")} ${uiText("ui.MobileWebTab.portLabel")}`}
                    value={webPortInput}
                    onChange={(e) => { setWebPortInput(e.target.value); setWebPortError(false); }}
                    onBlur={() => void applyPort("web")}
                    onKeyDown={(e) => { if (e.key === "Enter") void applyPort("web"); }}
                  />
                  <Toggle ariaLabel={uiText("ui.MobileWebTab.enableLabel")} checked={webEnabled} onChange={() => void toggleEnabled()} disabled={!status} />
                </div>
              </div>

              {(appPortError || webPortError) && (
                <div className="text-[length:var(--text-11)] text-danger px-1">{uiText("ui.MobileWebTab.portInvalid")}</div>
              )}

              {status && status.lanAddresses.length > 1 && (
                <div className="flex items-center gap-2 px-1">
                  <span className="text-[length:var(--text-2xs)] text-text-muted shrink-0">{uiText("ui.MobileWebTab.lanSelect")}</span>
                  <select
                    className="flex-1 min-w-0 px-2 py-1 rounded-[var(--radius-lg)] bg-surface-alt border border-border text-text-primary text-[length:var(--text-2xs)]"
                    value={host}
                    onChange={(e) => changeHost(e.target.value)}
                  >
                    {status.lanAddresses.map((address) => <option key={address} value={address}>{address}</option>)}
                  </select>
                </div>
              )}

              {qrKind === "web" && pairs?.webCode && (
                <div className="rounded-[var(--radius-lg)] border border-border bg-surface-alt px-3 py-2 space-y-1.5">
                  <div className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.MobileWebTab.pairCodeLabel")}</div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-mono text-lg tracking-[0.18em] text-text-primary select-text tabular-nums">
                      {formatPairCode(pairs.webCode)}
                    </div>
                    <button
                      type="button"
                      className="text-[length:var(--text-2xs)] px-2 py-1 rounded-full bg-surface-hover text-text-secondary shrink-0 transition-colors"
                      onClick={() => void copyLink()}
                    >
                      {copied ? uiText("ui.MobileWebTab.copied") : uiText("ui.MobileWebTab.copyLink")}
                    </button>
                  </div>
                  <div className="text-[length:var(--text-11)] text-text-muted">{uiText("ui.MobileWebTab.pairCodeHint")}</div>
                </div>
              )}

              {devices.some((d) => d.id.startsWith("web-")) && (
                <button
                  type="button"
                  className="px-1 text-[length:var(--text-2xs)] text-text-secondary hover:text-danger transition-colors"
                  onClick={() => void revokeAllWeb()}
                >
                  {uiText("ui.MobileWebTab.revokeAll")}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {error && <div className="text-[length:var(--text-11)] text-danger px-1">{uiText("ui.MobileWebTab.actionFailed")}{appText(error)}</div>}
    </section>
  );
}
