import { useEffect, useState } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import "./window-controls.css";

/** Windows 自绘窗口按钮（最小化/最大化/关闭）——仅 win32 渲染，主题跟随 CSS 变量；
    三个 40px 热区在 TabBar 右侧预留的 128px 内 */
export function WindowControls(): JSX.Element | null {
  useUiLocale();
  const isWin = window.electronAPI?.platform === "win32";
  const [isMaximized, setIsMaximized] = useState(false);

  // 最大化状态：初始化查询 + 订阅广播；只在状态实际变化时 setState
  // （Proma 注释的坑：频繁重渲染会让 Chromium 重算拖拽区域，期间点击按钮会被 OS 误判为标题栏点击）
  useEffect(() => {
    if (!isWin) return;
    let acceptSnapshot = true;
    window.electronAPI.win.isMaximized()
      .then((m) => { if (acceptSnapshot) setIsMaximized(m); })
      .catch((e: unknown) => console.error("[window] isMaximized failed", e));
    const unsub = window.electronAPI.win.onMaximizedChanged((m) => {
      acceptSnapshot = false;
      setIsMaximized((prev) => (prev === m ? prev : m));
    });
    return () => { acceptSnapshot = false; unsub(); };
  }, [isWin]);

  if (!isWin) return null;

  const minimize = uiText("window.minimize");
  const resize = isMaximized ? uiText("window.restore") : uiText("window.maximize");
  const close = uiText("common.close");
  return (
    <div className="window-controls absolute inset-y-0 right-0 z-float flex select-none">
      <button type="button" className="window-control" title={minimize} aria-label={minimize}
        onClick={() => window.electronAPI.win.minimize()}>
        <svg className="window-minimize" viewBox="0 0 18 18" aria-hidden="true">
          <path d="M3.5 9.5h11" />
        </svg>
      </button>
      <button type="button" className="window-control" title={resize} aria-label={resize}
        onClick={() => window.electronAPI.win.maximize()}>
        <svg className="window-resize" data-maximized={isMaximized} viewBox="0 0 18 18" aria-hidden="true">
          <path d="M6 5.8Q6 2.9 9 2.9h3.1q3 0 3 3V9q0 3-2.9 3" />
          <rect x="3.5" y="3.5" width="11" height="11" rx="2.85" />
        </svg>
      </button>
      <button type="button" className="window-control window-close" title={close} aria-label={close}
        onClick={() => window.electronAPI.win.close()}>
        <svg viewBox="0 0 18 18" aria-hidden="true">
          <path d="m4 4 10 10M14 4 4 14" />
        </svg>
      </button>
    </div>
  );
}
