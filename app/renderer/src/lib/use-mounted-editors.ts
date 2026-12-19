import { useLayoutEffect, useRef } from "react";
import { useSettingsStore } from "../stores/settings-store";

/** 只保留实际打开过的实例。当前文件和未保存文件优先占用名额，超额时也不能丢失编辑。 */
export function useMountedEditors(files: { id: string; dirty?: boolean }[], current?: string | null): Set<string> {
  const limit = useSettingsStore(s => s.performanceProfile.maxMountedEditors);
  const recent = useRef<string[]>([]);
  const open = new Map(files.map(file => [file.id, file]));
  const order = recent.current.filter(id => open.has(id) && id !== current);
  if (current && open.has(current)) order.unshift(current);
  const mounted = new Set(order.filter(id => id === current || open.get(id)?.dirty));
  for (const id of order) {
    if (mounted.size >= limit) break;
    mounted.add(id);
  }
  // 只有提交后的渲染才能更新顺序，升档也不主动重建已卸载的模型。
  useLayoutEffect(() => { recent.current = order.filter(id => mounted.has(id)); });
  return mounted;
}
