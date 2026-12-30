import { useEffect, useState } from "react";

/** 检测当前系统减少动态效果偏好 */
export function usePrefersReducedMotion(override: "system" | "reduce" = "system"): boolean {
  const [systemReduced, setSystemReduced] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setSystemReduced(mq.matches);
    setSystemReduced(mq.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  return override === "reduce" || systemReduced;
}
