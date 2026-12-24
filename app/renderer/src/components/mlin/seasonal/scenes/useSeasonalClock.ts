import { useEffect, useState } from "react";
import { msUntilNextLocalMidnight } from "../calendar/resolver";

/**
 * 订阅本地时间：启动、休眠/可见性恢复、时区/午夜跨日时自动更新。
 * 精确按下一午夜设置定时器，避免固定 24 小时轮询。
 */
export function useSeasonalClock(active: boolean): Date {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!active || typeof window === "undefined") return;
    let timer: number | undefined;
    const schedule = () => {
      window.clearTimeout(timer);
      const current = new Date();
      setNow(current);
      timer = window.setTimeout(schedule, msUntilNextLocalMidnight(current));
    };
    const onVisibility = () => {
      if (!document.hidden) schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onVisibility);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onVisibility);
    };
  }, [active]);

  return now;
}

/** 检测当前系统减少动态效果偏好 */
export function usePrefersReducedMotion(override: "system" | "reduce"): boolean {
  const [systemReduced, setSystemReduced] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setSystemReduced(mq.matches);
    setSystemReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return override === "reduce" || systemReduced;
}

/** 检测当前窗口页面是否可见 */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => (typeof document === "undefined" ? true : !document.hidden));
  useEffect(() => {
    if (typeof document === "undefined") return;
    const update = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  return visible;
}
