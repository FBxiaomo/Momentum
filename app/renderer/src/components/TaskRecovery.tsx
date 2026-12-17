import { useEffect, useState } from "react";
import { uiText, useUiLocale } from "../lib/i18n";

export function useInterruptedTask(root: string, sessionId: string, enabled: boolean) {
  const [task, setTask] = useState<{ root: string; sessionId: string; id: string; updated: number }>();
  useEffect(() => {
    if (!enabled || !sessionId || sessionId.startsWith("__new_")) {
      setTask(undefined);
      return;
    }
    const project = window.electronAPI.project;
    if (!project?.interrupted) return;
    let live = true;
    let request = 0;
    const load = async () => {
      const revision = ++request;
      try {
        const [latest] = await project.interrupted(root, sessionId);
        if (live && revision === request) setTask(latest && { root, sessionId, id: latest.id, updated: latest.updated });
      } catch (error) {
        if (live && revision === request) setTask(undefined);
        console.warn("Task recovery", error);
      }
    };
    void load();
    window.addEventListener("focus", load);
    return () => { live = false; window.removeEventListener("focus", load); };
  }, [root, sessionId, enabled]);
  return enabled && task?.root === root && task.sessionId === sessionId ? task : undefined;
}

export function ProjectWorktreeAction({ projectId, root }: { projectId: string; root: string }) {
  useUiLocale();
  const [git, setGit] = useState(false);
  useEffect(() => {
    let live = true;
    void window.electronAPI?.project?.hasGit?.(projectId).then(value => {
      if (live) setGit(value);
    }).catch(() => { if (live) setGit(false); });
    return () => { live = false; };
  }, [projectId, root]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function openWorktree() {
    setPending(true);
    setError("");
    try {
      const target = await window.electronAPI.project.worktree(projectId);
      if (target) await window.electronAPI.window.openProject(target);
    } catch (e) { setError(String(e)); }
    finally { setPending(false); }
  }
  if (!git && !error) return null;
  return <div className="ml-[var(--chat-content-inset)] mr-[var(--chat-content-inset-right)] mb-1 flex flex-wrap items-center gap-2 text-xs text-text-muted">
    {git && <button type="button" className="hover:text-accent" disabled={pending} onClick={() => void openWorktree()}>⑂ {uiText("workspace.create")}</button>}
    {error && <span role="alert" className="break-all text-danger">{error}</span>}
  </div>;
}
