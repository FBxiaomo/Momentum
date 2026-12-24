import { useRef, useState, type CSSProperties } from "react";
import { create } from "zustand";
import { useFoldBody } from "./ui/useFoldBody";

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
  const [revision, setRevision] = useState(0);
  const reopeningDuringExit = useRef(false);
  const fold = useFoldBody(open, next => {
    // 反向操作时收起动画可能尚未卸载内容，重新挂载以丢弃仍在退场的子详情。
    if (next && reopeningDuringExit.current) setRevision(value => value + 1);
    setOpen(key, next, next);
    onChange?.(next);
  });
  const toggle = () => {
    reopeningDuringExit.current = !open && fold.bodyMounted;
    // 子级仍在展开时，用收起瞬间的可见高度限制父级，防止退场先向下撑开页面。
    if (open) setExitHeight(ref.current?.getBoundingClientRect().height);
    else if (!fold.bodyMounted) setExitHeight(undefined);
    fold.toggle();
  };
  const exiting = !open && fold.bodyMounted && exitHeight !== undefined;
  const panelProps = {
    ref,
    className: "md-fold execution-fold",
    inert: !open,
    "data-exiting": exiting || undefined,
    style: exiting ? { "--execution-exit-height": `${exitHeight}px` } as CSSProperties : undefined,
  };
  return { open, bodyMounted: fold.bodyMounted, revision, toggle, panelProps };
}
