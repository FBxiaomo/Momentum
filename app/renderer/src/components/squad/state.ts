import { useEffect, useEffectEvent, useRef, useState } from "react";
import { create } from "zustand";
import type { SquadApi, SquadChange, SquadCommand, SquadProject, SquadSource, SquadListOptions } from "@shared/squad";
import type { SquadOperation } from "@shared/squad-team";
import { useTabStore } from "../../stores/tab-store";
import { uiText } from "../../lib/i18n";
import { SQUAD_TASKS_ENABLED } from "./availability";

type View = { mode: "group"; messageId?: string; page?: number } | ({ mode: "tasks"; id?: string } & SquadListOptions);
export type Delegation =
  | { kind: "project"; target: SquadProject; title: string }
  | { kind: "group"; messageId: string; text: string }
  | { kind: "direct" };
interface Navigation {
  view: View;
  dialog?: Delegation;
  jump?: Extract<SquadSource, { kind: "project" }>;
}

export const useSquad = create<Navigation>(() => ({ view: { mode: "group" } }));

export function openSquad(view: View = { mode: "group" }) {
  if (!SQUAD_TASKS_ENABLED && view.mode === "tasks") view = { mode: "group" };
  useSquad.setState({ view, jump: undefined });
  useTabStore.getState().openTab({ id: "", type: "squad", title: "Squad" });
}
export function delegateToSquad(dialog?: Delegation) {
  if (SQUAD_TASKS_ENABLED) useSquad.setState({ dialog });
}

export async function squadDeletionNotice(projectId: string, sessionId?: string) {
  const api = window.electronAPI?.squad;
  if (!api) return "";
  try {
    const count = await api.linkedCount({ projectId, sessionId });
    return count ? "\n" + uiText("squad.deleteHint", { total: count }) : "";
  } catch {
    return "\n" + uiText("squad.countFailed");
  }
}

export function squadError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("SQUAD_SOURCE")) return uiText("squad.sourceChanged");
  if (message.includes("SQUAD_CONFLICT")) return uiText("squad.conflict");
  for (const code of ["MEMBER", "MODEL", "UNPRICED", "DISTINCT", "BUSY", "EXPORT", "BUDGET", "QUESTION", "MATERIAL", "CHANNEL", "WORKSPACE", "TOOLS"]) {
    if (message.includes("SQUAD_" + code)) return uiText("squad.issue." + code.toLowerCase());
  }
  return uiText("squad.failed");
}

// 订阅先于读取，防止初次载入漏掉更新。只接收当前页面最后一次请求的结果。
export function useSquadQuery<T>(key: string | undefined, read: (api: SquadApi) => Promise<T>,
  matches: (change: SquadChange) => boolean) {
  const [snapshot, setSnapshot] = useState<{ key: string; value?: T; error?: string }>();
  const [version, setVersion] = useState(0);
  const query = useEffectEvent(read);
  const relevant = useEffectEvent(matches);
  useEffect(() => {
    const api = window.electronAPI?.squad;
    if (!key || !api) return;
    let revision = 0;
    const load = async () => {
      const current = ++revision;
      try {
        const value = await query(api);
        if (current === revision) setSnapshot({ key, value });
      } catch (error) {
        if (current === revision) setSnapshot({ key, error: squadError(error) });
      }
    };
    const off = api.onChanged(event => { if (relevant(event)) void load(); });
    void load();
    return () => { revision++; off(); };
  }, [key, version]);
  const current = snapshot && snapshot.key === key ? snapshot : undefined;
  return { value: current?.value, error: current?.error, retry: () => setVersion(n => n + 1) };
}

export function useSquadAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitted = useRef(false);
  const commit = async (command: SquadCommand | SquadOperation) => {
    if (submitted.current) return false;
    submitted.current = true;
    setError("");
    setBusy(true);
    try { await window.electronAPI.squad.commit(command); return true; }
    catch (reason) { setError(squadError(reason)); return false; }
    finally { submitted.current = false; setBusy(false); }
  };
  return { busy, error, commit };
}

export function useSquadTeam(active = true) {
  return useSquadQuery(active ? "settings" : undefined, api => api.settings(), event => event.kind === "settings");
}

export function useSquadPending(active = true) {
  return useSquadQuery(SQUAD_TASKS_ENABLED && active ? "pending" : undefined, api => api.pending(),
    change => change.kind === "task" || change.kind === "source").value ?? 0;
}
