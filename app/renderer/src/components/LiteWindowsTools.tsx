import { useEffect, useState } from "react";
import { IS_LITE } from "@shared/edition";
import type { LiteComponentStatus } from "@shared/lite-component";
import { appText, uiI18n, uiText, useUiLocale } from "../lib/i18n";

function formatBytes(bytes: number): string {
  return new Intl.NumberFormat(uiI18n.language, { maximumFractionDigits: 1, style: "unit", unit: "megabyte" }).format(bytes / 1_000_000);
}

export function LiteWindowsTools({ terminal = false }: { terminal?: boolean }) {
  const enabled = IS_LITE && window.electronAPI?.platform === "win32";
  useUiLocale();
  const [status, setStatus] = useState<LiteComponentStatus>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const value = await window.electronAPI.liteComponents.status();
        if (!live) return;
        setStatus(value);
        if (working || value.busy) timer = setTimeout(() => void refresh(), 750);
      } catch (cause) {
        if (live) setError(String(cause instanceof Error ? cause.message : cause));
      }
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [enabled, working]);

  if (!enabled || (terminal && status?.installed && !status.busy)) return null;
  const action = async () => {
    setWorking(true);
    setError("");
    try {
      setStatus(await (status?.installed ? window.electronAPI.liteComponents.remove() : window.electronAPI.liteComponents.install()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setWorking(false);
    }
  };
  const errorKey = error.match(/liteComponents\.(?:required|lowDisk|busy)/)?.[0];
  return <section className={terminal ? "p-3 border-b border-border" : "p-4 border border-border rounded-[var(--radius-lg)]"}>
    <h3 className="text-sm font-medium">{uiText("liteComponents.title")}</h3>
    <p className="mt-1 text-xs text-text-secondary">{uiText("liteComponents.description")}</p>
    {status && <p className="mt-2 text-xs text-text-secondary">
      {uiText("liteComponents.free", { size: formatBytes(status.freeBytes) })}
      {status.installed && ` · ${uiText("liteComponents.used", { size: formatBytes(status.installedBytes) })}`}
      {status.downloadBytes && !status.installed ? ` · ${uiText("liteComponents.downloadSize", { size: formatBytes(status.downloadBytes) })}` : ""}
    </p>}
    {(working || status?.busy) && <div className="mt-2 text-xs" role="status">
      {uiText(status?.percent === 100 ? "liteComponents.unpacking" : "liteComponents.working")}
      {status?.percent !== undefined && <progress className="block w-full mt-1" aria-label={uiText("liteComponents.working")} value={status.percent} max={100} />}
    </div>}
    {error && <p className="mt-2 text-xs text-danger" role="alert">{errorKey ? uiText(errorKey) : appText(error)}</p>}
    <button className="btn-accent mt-2" type="button" disabled={!status || working || status.busy} onClick={() => void action()}>
      {uiText(status?.installed ? "liteComponents.remove" : error ? "environment.retry" : "liteComponents.install")}
    </button>
  </section>;
}
