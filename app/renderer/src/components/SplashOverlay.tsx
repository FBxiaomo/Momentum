import { useEffect, useState } from "react";

/** 启动动画单周期时长（ms），确保至少完整播放 1 次 */
const SPLASH_CYCLE_MS = 1800;
/** 遮罩淡出结束后卸载 DOM 的收尾缓冲（与 --md-spring-effects-slow-dur 对齐） */
const SPLASH_EXIT_MS = 360;

export interface SplashOverlayProps {
  /** 应用核心初始化是否就绪（与最少播放 1 个完整周期取逻辑与） */
  ready: boolean;
}

/**
 * 应用启动模糊加载层（参考 momentum-workstation-v3「v1 轻推回位」）：
 * - 居中展示柔雾红紫泛光 + 轻推回位切隙 Logo + Momentum 字标 + 渐变扫光条；
 * - 保证至少完整播放 1 次 1.8s 周期且应用就绪后平滑淡出并卸载，不残留动画开销；
 * - prefers-reduced-motion 开启时跳过强制等待。
 */
export function SplashOverlay({ ready }: SplashOverlayProps): JSX.Element | null {
  const [minCycleDone, setMinCycleDone] = useState(() =>
    typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches,
  );
  const [unmounted, setUnmounted] = useState(false);

  useEffect(() => {
    if (minCycleDone) return;
    const timer = setTimeout(() => setMinCycleDone(true), SPLASH_CYCLE_MS);
    return () => clearTimeout(timer);
  }, [minCycleDone]);

  const hiding = ready && minCycleDone;

  useEffect(() => {
    if (!hiding) return;
    const timer = setTimeout(() => setUnmounted(true), SPLASH_EXIT_MS);
    return () => clearTimeout(timer);
  }, [hiding]);

  if (unmounted) return null;

  return (
    <div
      className={hiding ? "splash-overlay is-hidden" : "splash-overlay"}
      role="status"
      aria-live="polite"
      aria-label="Momentum"
    >
      <div className="splash-glow" aria-hidden="true">
        <div className="v1-mark">
          <i className="shoulder" />
          <i className="arrow" />
          <i className="foot" />
        </div>
      </div>
      <div className="splash-label">
        <span className="splash-title">Momentum</span>
        <div className="splash-bar" aria-hidden="true" />
      </div>
    </div>
  );
}
