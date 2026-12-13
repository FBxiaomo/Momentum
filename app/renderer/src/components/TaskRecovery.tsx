import { useEffect, useState } from "react";
import { uiText, useUiLocale } from "../lib/i18n";

export function TaskRecovery({ root, sid, projectId, busy, resume }: {
  root: string; sid: string; projectId: string; busy: boolean; resume: (text: string) => Promise<unknown>;
}) {
  useUiLocale();
  const [git, setGit] = useState(false);
  useEffect(() => {
    let live = true;
    void window.electronAPI?.project?.hasGit?.(projectId).then(value => {
      if (live) setGit(value);
    }).catch(() => { if (live) setGit(false); });
    return () => { live = false; };
  }, [projectId, root]);
  const [jobs, setJobs] = useState<Array<{ id: string; title: string; phase: string }>>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (busy || !sid || sid.startsWith("__new_")) return;
    let live = true;
    const load = () => window.electronAPI?.project?.interrupted?.(root, sid).then(rows => {
      if (live) setJobs(rows);
    }).catch(e => { if (live) console.warn("Task recovery", e); });
    void load();
    window.addEventListener("focus", load);
    return () => { live = false; window.removeEventListener("focus", load); };
  }, [root, sid, busy]);
  async function action(id?: string) {
    setPending(true);
    setError("");
    try {
      if (id) await resume(uiText("workspace.resumeRequest", { v0: id }));
      else {
        const target = await window.electronAPI.project.worktree(projectId);
        if (target) await window.electronAPI.window.openProject(target);
      }
    } catch (e) { setError(String(e)); }
    finally { setPending(false); }
  }
  if (!git && (!jobs.length || busy) && !error) return null;
  return <div className="ml-[var(--chat-content-inset)] mr-[var(--chat-content-inset-right)] mb-1 flex flex-wrap items-center gap-2 text-xs text-text-muted">
    {git && <button type="button" className="hover:text-accent" disabled={pending} onClick={() => void action()}>⑂ {uiText("workspace.create")}</button>}
    {!busy && jobs.map(job => <button key={job.id} type="button" disabled={pending} className="max-w-full truncate text-accent hover:underline"
      title={job.title} onClick={() => void action(job.id)}>{uiText("workspace.resume")} · {job.title}</button>)}
    {error && <span role="alert" className="break-all text-danger">{error}</span>}
  </div>;
}
