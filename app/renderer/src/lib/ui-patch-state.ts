import { useLayoutEffect } from "react";
import { create } from "zustand";

export const useUiPatchRevision = create<number>(() => 0);

// 未提交的内容属于组件，隐藏的标签和折叠的编辑器也要有否决权。
const blockers = new Set<symbol>();
export function useUiPatchBlocker(blocked: boolean) {
  useLayoutEffect(() => {
    if (!blocked) return;
    const token = Symbol();
    blockers.add(token);
    return () => { blockers.delete(token); };
  }, [blocked]);
}

export function hasUiPatchBlockers() { return blockers.size > 0; }
