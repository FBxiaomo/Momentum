import { ActivityMark } from "../ActivityMark";
import { appText, useUiLocale } from "../../lib/i18n";
import { useEffect, useState } from "react";

/**
 * 全局轻提示（替换 window.alert）。
 * 模块级调用：toast("消息") —— 顶部居中浮出，2.5s 自动消失。
 */

interface ToastState {
  id: number;
  message: string;
  mark?: "branch";
}

let listenerRef: ((t: ToastState | null) => void) | null = null;
let seq = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

export function toast(message: string, mark?: "branch"): void {
  if (timer) { clearTimeout(timer); timer = null; }
  listenerRef?.({ id: ++seq, message, mark });
  timer = setTimeout(() => listenerRef?.(null), 2500);
}

/** 挂载点：放在 App 根部（toast 层，高于确认框与弹窗） */
export function ToastHost(): JSX.Element | null {
  useUiLocale();
  const [t, setToastLocal] = useState<ToastState | null>(null);
  useEffect(() => {
    listenerRef = (v) => setToastLocal(v);
    return () => { listenerRef = null; if (timer) clearTimeout(timer); };
  }, []);
  if (!t) return null;

  return (
    <div
      key={t.id}
      role="status"
      className="md-toast fixed top-4 left-1/2 -translate-x-1/2 z-toast pointer-events-none motion-toast-in"
    >
      {t.mark ? <span className="flex items-center gap-2"><ActivityMark size={20} action={t.mark} />{appText(t.message)}</span> : appText(t.message)}
    </div>
  );
}
