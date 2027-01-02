import { useLayoutEffect, useState, type RefObject } from "react";
import { motionAllowed } from "../../lib/material-motion";
import "./layer-presence.css";

/**
 * 关闭时立即释放焦点、键盘和指针，只保留原来的视觉层直到透明度过渡结束。
 * 重新打开沿用同一个面板，让 CSS 从当前位置反向。表单内容可用 cycle 重置。
 */
export function useLayerPresence<T>(value: T | null, ref: RefObject<HTMLElement | null>) {
  const open = value !== null;
  const [state, setState] = useState({ value, open, cycle: 0 });
  if (open !== state.open || (open && value !== state.value)) {
    setState({ value: value ?? state.value, open, cycle: state.cycle + Number(open && !state.open) });
  }

  useLayoutEffect(() => {
    if (open || state.value === null) return;
    const layer = ref.current;
    const fade = layer && !document.hidden && motionAllowed(layer)
      ? layer.getAnimations?.().find(item => "transitionProperty" in item && item.transitionProperty === "opacity")
      : undefined;
    let current = true;
    const release = () => {
      if (current) setState(previous => previous === state ? { ...previous, value: null } : previous);
    };
    if (!fade) { release(); return; }
    // 切换减少动效会取消过渡，隐藏窗口会暂停渲染，两者都应立即回收。
    void fade.finished.then(release, release);
    document.addEventListener("visibilitychange", release);
    return () => {
      current = false;
      document.removeEventListener("visibilitychange", release);
    };
  }, [open, ref, state]);

  return { value: state.value, cycle: state.cycle, layerProps: {
    "data-layer-open": open, inert: !open, "aria-hidden": !open || undefined,
  } };
}
