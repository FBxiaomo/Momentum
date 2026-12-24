import { useEffect, useState } from "react";
import { IS_LITE } from "@shared/edition";
import type { LiteComponentStatus } from "@shared/lite-component";
import { appText, uiI18n, uiText, useUiLocale } from "../lib/i18n";

function formatBytes(bytes: number): string {
  return new Intl.NumberFormat(uiI18n.language, { maximumFractionDigits: 1, style: "unit", unit: "megabyte" }).format(bytes / 1_000_000);
}

export function LiteWindowsTools({ terminal = false, probedAt }: { terminal?: boolean; probedAt?: number }) {
  const enabled = IS_LITE && window.electronAPI?.platform === "win32";
  useUiLocale();
  const [status, setStatus] = useState<LiteComponentStatus>();
  const [working, setWorking] = useState(false);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState("");
  const [probeError, setProbeError] = useState("");

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const value = await window.electronAPI.liteComponents.status();
        if (!live) return;
        setProbeError("");
        setStatus(value);
        if (working || value.busy) timer = setTimeout(() => void refresh(), 750);
      } catch (cause) {
        if (live) {
          setStatus(undefined);
          setProbeError(String(cause instanceof Error ? cause.message : cause));
        }
      }
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [enabled, working, retry, probedAt]);

  if (!enabled || (terminal && !error && !probeError && !working && (!status || (!status.busy && (status.installed || status.systemRuntime))))) return null;
  const action = async () => {
    if (!status) {
      setProbeError("");
      setError("");
      setRetry(value => value + 1);
      return;
    }
    setWorking(true);
    setError("");
    try {
      setStatus(await (status?.installed ? window.electronAPI.liteComponents.remove() : window.electronAPI.liteComponents.install()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorking(false);
      void window.electronAPI.env.retest().catch(() => setError(uiText("settings.detectFailed")));
    }
  };
  const message = probeError || error;
  const errorKey = message.match(/liteComponents\.(?:required|lowDisk|busy)/)?.[0];
  return <section className={terminal ? "p-3 border-b border-border" : "p-4 border border-border rounded-[var(--radius-lg)]"}>
    <h3 className="text-sm font-medium">{uiText("liteComponents.title")}</h3>
    <p className="mt-1 text-xs text-text-secondary">{uiText(status?.systemRuntime ? "liteComponents.system" : "liteComponents.description")}</p>
    {status && <p className="mt-2 text-xs text-text-secondary">
      {uiText("liteComponents.free", { size: formatBytes(status.freeBytes) })}
      {status.installedBytes > 0 && ` · ${uiText("liteComponents.used", { size: formatBytes(status.installedBytes) })}`}
      {status.downloadBytes && !status.installed ? ` · ${uiText("liteComponents.downloadSize", { size: formatBytes(status.downloadBytes) })}` : ""}
    </p>}
    {(working || status?.busy) && <div className="mt-2 text-xs" role="status">
      {uiText(status?.percent === 100 ? "liteComponents.unpacking" : "liteComponents.working")}
      {status?.percent !== undefined && <progress className="block w-full mt-1" aria-label={uiText("liteComponents.working")} value={status.percent} max={100} />}
    </div>}
    {message && <p className="mt-2 text-xs text-danger" role="alert">{errorKey ? uiText(errorKey) : appText(message)}</p>}
    <button className={status?.systemRuntime || status?.installed ? "settings-action mt-2" : "btn-accent mt-2"} type="button" disabled={(!status && !probeError) || working || status?.busy} onClick={() => void action()}>
      {uiText(working || status?.busy ? "liteComponents.working" : status?.installed ? "liteComponents.remove" : message ? "environment.retry" : !status ? "settings.detecting" : status.systemRuntime ? "liteComponents.optional" : "liteComponents.install")}
    </button>
  </section>;
}
