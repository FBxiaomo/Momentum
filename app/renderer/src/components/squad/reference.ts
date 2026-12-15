import { useLayoutEffect, useRef, useState } from "react";
import type { SquadReceipt } from "@shared/squad";
import { uiText } from "../../lib/i18n";
import { toast } from "../ui/Toast";

export async function loadSquadReference(item: SquadReceipt, projectId: string | undefined, sessionId: string) {
  const source = item.source;
  if (item.status !== "accepted" || source.kind !== "project" || projectId !== source.projectId || sessionId !== source.sessionId) return;
  const task = await window.electronAPI.squad.detail(item.id);
  if (!task?.linked || !task.result || task.status !== "accepted" || task.revision !== item.revision ||
    task.source.kind !== "project" || task.source.entryId !== source.entryId || task.source.projectId !== projectId ||
    task.source.sessionId !== sessionId) return;
  const text = task.result.length > 1800 ? task.result.slice(0, 1800) + "…" : task.result;
  return { task: item.id, revision: task.revision, text };
}

// 只将用户选定并再次核实的版本附在下一次普通发送上。草稿、排队与停止仍走原输入框。
export function useSquadReference(projectId: string | undefined, sessionId: string, active: boolean) {
  const [selected, setSelected] = useState<SquadReceipt>();
  const generation = useRef(0);
  useLayoutEffect(() => {
    setSelected(undefined);
    return () => { generation.current++; };
  }, [projectId, sessionId]);
  const clear = () => { generation.current++; setSelected(undefined); };
  const choose = (item: SquadReceipt) => { generation.current++; setSelected(item); };
  const attach = async (text: string) => {
    if (!selected) return text;
    const current = generation.current;
    const reference = await loadSquadReference(selected, projectId, sessionId).catch(() => undefined);
    if (generation.current !== current) return;
    if (!reference) { clear(); toast(uiText("squad.staleReference")); return; }
    return text.trimEnd() + "\n\n" + uiText("squad.referenceHeader") + "\n" + JSON.stringify(reference);
  };
  return { selected: active ? selected : undefined, clear, choose, attach };
}
