import { useLayoutEffect, useRef, useState } from "react";
import { create } from "zustand";

/** Renderer memory only: switching tabs retains intent; restarting restores defaults. */
export const useProcessDisclosure = create<{
  expanded: Record<string, boolean>;
  setOpen: (key: string, open: boolean, resetDescendants?: boolean) => void;
  toggle: (key: string, defaultOpen?: boolean) => void;
  close: (key: string) => void;
}>((set, get) => ({
  expanded: {},
  close: (key) => set(state => {
    if (state.expanded[key] === undefined) return state;
    const expanded = { ...state.expanded };
    delete expanded[key];
    return { expanded };
  }),
  setOpen: (key, open, resetDescendants = false) => set(state => {
    if (state.expanded[key] === open && !resetDescendants) return state;
    const expanded = { ...state.expanded, [key]: open };
    if (resetDescendants) {
      for (const descendant of Object.keys(expanded)) {
        if (descendant.startsWith(`${key}:`)) delete expanded[descendant];
      }
    }
    const keys = Object.keys(expanded);
    if (keys.length > 300) delete expanded[keys[0]!];
    return { expanded };
  }),
  toggle: (key, defaultOpen = false) => {
    const open = !(get().expanded[key] ?? defaultOpen);
    get().setOpen(key, open, open);
  },
}));

export function useProcessFold(key: string, onChange?: (open: boolean) => void) {
  const open = useProcessDisclosure(state => state.expanded[key] ?? false);
  const setOpen = useProcessDisclosure(state => state.setOpen);
  const ref = useRef<HTMLDivElement>(null);
  const [exitHeight, setExitHeight] = useState<number>();
  // 外层网格常驻，首次点击即可同步切换 aria-expanded 与 inert。只在退场期间保留详情。
  const exiting = !open && exitHeight !== undefined;
  useLayoutEffect(() => {
    if (!exiting) return;
    const transitions = document.hidden ? [] : ref.current?.getAnimations?.() ?? [];
    if (!transitions.length) { setExitHeight(undefined); return; }
    let current = true;
    void Promise.allSettled(transitions.map(animation => animation.finished)).then(() => {
      if (current) setExitHeight(undefined);
    });
    return () => { current = false; };
  }, [exiting]);
  const toggle = () => {
    const next = !useProcessDisclosure.getState().expanded[key];
    // 子级还在展开时，父级不能在收起途中变高。反向时保留同一棵详情树与局部状态。
    setExitHeight(next ? undefined : ref.current?.getBoundingClientRect().height);
    setOpen(key, next, next && !exiting);
    onChange?.(next);
  };
  const panelProps = {
    ref,
    className: "md-fold execution-fold",
    inert: !open,
    style: exiting ? { maxBlockSize: exitHeight } : undefined,
  };
  return { open, bodyMounted: open || exiting, toggle, panelProps };
}
