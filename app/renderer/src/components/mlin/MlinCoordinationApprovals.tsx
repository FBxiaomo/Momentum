import { useCallback, useEffect, useRef, useState } from "react";
import type {
  MlinApprovalDecision,
  MlinApprovalRequest,
  MlinCoordinationSnapshot,
  MlinGrantableProject,
  MlinReadCapability,
} from "@shared/mlin-coordination";
import { uiText } from "../../lib/i18n";

const coordText = (key: string) => uiText(`mlin.coordination.${key}`);

const BTN_NEUTRAL = "inline-flex shrink-0 items-center justify-center rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-text-primary transition-colors hover:bg-surface-hover disabled:opacity-50";
const BTN_ACCENT = "inline-flex shrink-0 items-center justify-center rounded-md border border-accent-border bg-accent-soft px-2.5 py-1 text-xs font-medium text-accent transition-opacity hover:opacity-90 disabled:opacity-50";
const BTN_DANGER = "inline-flex shrink-0 items-center justify-center rounded-md border border-danger-border bg-danger-soft px-2.5 py-1 text-xs font-medium text-danger transition-opacity hover:opacity-90 disabled:opacity-50";

const READ_CAPABILITIES: readonly MlinReadCapability[] = ["catalog", "sessions", "progress", "excerpt"];

function allowedActions(status: MlinApprovalRequest["status"]): MlinApprovalDecision[] {
  if (status === "pending") return ["approve", "deny", "revoke"];
  if (status === "approved") return ["revoke"];
  return [];
}

/**
 * 独立 Mlin 窗口内的协调只读授权、审批与撤销面板（P2）。
 *
 * 只读许可绝不等同于写权限；P3 设置修改提案仍严格关闭。
 */
export function MlinCoordinationApprovals(): JSX.Element {
  const [snapshot, setSnapshot] = useState<MlinCoordinationSnapshot | null>(null);
  const [projects, setProjects] = useState<MlinGrantableProject[]>([]);
  const [error, setError] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const [capability, setCapability] = useState<MlinReadCapability>("sessions");
  const [projectRef, setProjectRef] = useState("");
  const [sessionRef, setSessionRef] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [includeTitles, setIncludeTitles] = useState(false);
  const [ttlMinutes, setTtlMinutes] = useState("30");

  const lock = useRef(false);
  const alive = useRef(true);
  const serial = useRef(0);

  const refresh = useCallback(async () => {
    const api = window.electronAPI?.mlin?.coordination;
    if (!api) {
      if (alive.current) {
        setError(true);
        setSnapshot(null);
      }
      return;
    }
    const ticket = ++serial.current;
    try {
      const [nextSnapshot, nextProjects] = await Promise.all([
        api.snapshot(),
        api.projectsForGrant?.() ?? Promise.resolve([]),
      ]);
      if (!alive.current || ticket !== serial.current) return;
      setSnapshot(nextSnapshot);
      setProjects(nextProjects);
      setError(false);
    } catch {
      if (alive.current && ticket === serial.current) {
        setError(true);
        setSnapshot(null);
      }
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const onVisible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(onVisible, 2000);
    return () => {
      alive.current = false;
      serial.current++;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  const perform = async (fn: () => Promise<unknown>, successKey: string) => {
    if (lock.current || error) return;
    lock.current = true;
    setBusy(true);
    setNote("");
    try {
      await fn();
      if (alive.current) setNote(successKey);
    } catch {
      if (alive.current) setNote("actionError");
    } finally {
      await refresh();
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const api = window.electronAPI?.mlin?.coordination;
  const ttl = Number(ttlMinutes);
  const needsSession = capability === "excerpt";
  const canCreateGrant = !!api && !!snapshot?.auditWritable
    && Number.isSafeInteger(ttl) && ttl >= 1 && ttl <= 1440
    && projects.some(project => project.projectRef === projectRef)
    && (!needsSession || !!sessionRef.trim());

  return (
    <section
      data-mlin-coordination-panel
      aria-label={coordText("title")}
      className="my-3 grid gap-2 rounded-lg border border-divider bg-surface p-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-text-primary">{coordText("title")}</h3>
        <span className="rounded-full bg-accent-soft px-2 py-0.5 text-xs text-accent">
          {coordText("p2PhaseBadge")}
        </span>
      </div>

      <p className="text-xs text-text-secondary">{coordText("p2Notice")}</p>

      {error && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger">
          <span>{coordText("readError")}</span>
          <button type="button" className={BTN_NEUTRAL} onClick={() => void refresh()}>
            {coordText("refresh")}
          </button>
        </p>
      )}

      {note && (
        <p role="status" className="text-xs text-text-secondary">{coordText(note)}</p>
      )}

      {!error && !snapshot && (
        <p className="text-xs text-text-secondary">{coordText("loading")}</p>
      )}

      {snapshot && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
            <span>{uiText("mlin.coordination.generation", { n: snapshot.generation })}</span>
            <span>{uiText("mlin.coordination.activeGrants", { n: snapshot.activeGrantCount })}</span>
            <span>{uiText("mlin.coordination.pendingCount", { n: snapshot.pendingCount })}</span>
            <span className={snapshot.auditWritable ? "text-text-secondary" : "text-warning"}>
              {coordText(snapshot.auditWritable ? "auditOk" : "auditUnavailable")}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-start gap-2">
            <button
              type="button"
              className={BTN_NEUTRAL}
              disabled={busy || !api}
              onClick={() => void refresh()}
            >
              {coordText("refresh")}
            </button>
            <button
              type="button"
              data-mlin-coord-revoke-all
              className={BTN_DANGER}
              disabled={busy || !api}
              onClick={() => void perform(async () => { await api?.revokeAll(); }, "revokedAll")}
            >
              {coordText("revokeAll")}
            </button>
          </div>

          <div className="grid gap-2 border-t border-divider pt-2">
            <h4 className="text-xs font-medium text-text-secondary">{coordText("grantsTitle")}</h4>
            <form
              className="grid gap-2 rounded border border-divider bg-sidebar p-2 text-xs"
              onSubmit={event => {
                event.preventDefault();
                if (!canCreateGrant) return;
                void perform(async () => {
                  await api?.createGrant({
                    capability,
                    principalKind: "desktop-tab",
                    projectRef,
                    ...(needsSession && sessionRef.trim() ? { sessionRef: sessionRef.trim() } : {}),
                    includeArchived,
                    includeTitles,
                    maxMessages: 4,
                    maxChars: 2000,
                    ttlMinutes: ttl,
                  });
                  setSessionRef("");
                }, "grantCreated");
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1">
                  <span>{coordText("capabilityLabel")}</span>
                  <select
                    className="em-input"
                    value={capability}
                    disabled={busy}
                    onChange={event => setCapability(event.target.value as MlinReadCapability)}
                  >
                    {READ_CAPABILITIES.map(item => (
                      <option key={item} value={item}>{coordText(`capability.${item}`)}</option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-1">
                  <span>{coordText("projectLabel")}</span>
                  <select
                    className="em-input max-w-[12rem]"
                    value={projectRef}
                    disabled={busy}
                    onChange={event => setProjectRef(event.target.value)}
                  >
                    <option value="">{coordText("chooseProject")}</option>
                    {projects.map(project => (
                      <option key={project.projectRef} value={project.projectRef}>{project.displayName}</option>
                    ))}
                  </select>
                </label>
              </div>
              {needsSession && (
                <label className="flex items-center gap-1">
                  <span>{coordText("sessionRefLabel")}</span>
                  <input
                    className="em-input min-w-0 flex-1"
                    value={sessionRef}
                    disabled={busy}
                    onChange={event => setSessionRef(event.target.value)}
                    placeholder="ses_..."
                  />
                </label>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={includeTitles}
                    disabled={busy}
                    onChange={event => setIncludeTitles(event.target.checked)}
                  />
                  <span>{coordText("includeTitles")}</span>
                </label>
                <label className="flex items-center gap-1">
                  <input
                    type="checkbox"
                    checked={includeArchived}
                    disabled={busy}
                    onChange={event => setIncludeArchived(event.target.checked)}
                  />
                  <span>{coordText("includeArchived")}</span>
                </label>
                <label className="flex items-center gap-1">
                  <span>{coordText("ttlLabel")}</span>
                  <input
                    type="number"
                    min={1}
                    max={1440}
                    className="em-input w-16"
                    value={ttlMinutes}
                    disabled={busy}
                    onChange={event => setTtlMinutes(event.target.value)}
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center justify-start gap-2">
                <button type="submit" data-mlin-coord-grant-create className={BTN_ACCENT} disabled={busy || !canCreateGrant}>
                  {coordText("createGrant")}
                </button>
              </div>
            </form>

            {snapshot.grants.length === 0 ? (
              <p className="text-xs text-text-secondary">{coordText("emptyGrants")}</p>
            ) : (
              <ul className="grid gap-1.5">
                {snapshot.grants.map(grant => (
                  <li
                    key={grant.id}
                    data-mlin-coord-grant={grant.id}
                    data-status={grant.status}
                    className="flex flex-wrap items-center justify-between gap-2 rounded border border-divider bg-sidebar p-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-text-primary">
                        {coordText(`capability.${grant.capability}`)} · {grant.projectRef}
                        {grant.sessionRef ? ` / ${grant.sessionRef}` : ""}
                      </div>
                      <div className="text-text-secondary">
                        {coordText(`grantStatus.${grant.status}`)} · {new Date(grant.expiresAt).toLocaleString()}
                      </div>
                    </div>
                    {grant.status === "active" && (
                      <button
                        type="button"
                        data-mlin-coord-grant-revoke={grant.id}
                        className={BTN_DANGER}
                        disabled={busy || !api}
                        onClick={() => void perform(async () => { await api?.revokeGrant({ id: grant.id }); }, "grantRevoked")}
                      >
                        {coordText("decision.revoke")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="grid gap-1.5 border-t border-divider pt-2">
            <h4 className="text-xs font-medium text-text-secondary">{coordText("approvalsTitle")}</h4>
            {snapshot.approvals.length === 0 ? (
              <p className="text-xs text-text-secondary">{coordText("emptyApprovals")}</p>
            ) : (
              <ul className="grid gap-2">
                {snapshot.approvals.map(item => (
                  <li
                    key={item.id}
                    data-mlin-coord-approval={item.id}
                    data-status={item.status}
                    className="grid gap-1 rounded border border-divider bg-sidebar p-2 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium text-text-primary">{item.tool}</span>
                      <span className="text-text-secondary">{coordText(`status.${item.status}`)}</span>
                    </div>
                    <div className="text-text-secondary">
                      {uiText("mlin.coordination.targetRef", { ref: item.targetRef })} · {uiText("mlin.coordination.revision", { n: item.revision })}
                    </div>
                    <div className="flex flex-wrap items-center justify-start gap-2">
                      {allowedActions(item.status).map(action => (
                        <button
                          key={action}
                          type="button"
                          data-mlin-coord-decision={action}
                          disabled={busy || !api || (action !== "revoke" && !snapshot.auditWritable)}
                          className={action === "approve" ? BTN_ACCENT : action === "revoke" ? BTN_DANGER : BTN_NEUTRAL}
                          onClick={() => void perform(async () => {
                            await api?.decide({ id: item.id, revision: item.revision, decision: action });
                          }, action === "revoke" ? "revoked" : action === "deny" ? "denied" : "approvedSkeleton")}
                        >
                          {coordText(`decision.${action}`)}
                        </button>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

        </>
      )}
    </section>
  );
}
