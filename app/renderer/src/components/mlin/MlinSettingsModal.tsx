import { Toggle } from "../ui/Toggle";
import { useCallback, useEffect, useState } from "react";
import { PrivateActivityLink } from "./MlinManagedActivity";
import { uiText, useUiLocale } from "../../lib/i18n";
import type { MlinScheduleKind, MlinStatus } from "@shared/mlin";
import { WechatChannelSection } from "../device/WechatChannelSection";
import { SelectionIndicator } from "../ui/SelectionIndicator";
import { PartnerPicker } from "./cats/PartnerPicker";
import { DialogCloseButton } from "../ui/DialogCloseButton";
import { toast } from "../ui/Toast";

type MlinSettingsTab = "wechat" | "schedules" | "persona";

interface MlinSettingsModalProps {
  open: boolean;
  status: MlinStatus | null;
  apiUnavailable: boolean;
  onClose: () => void;
  onStatusUpdated: (next: MlinStatus) => void;
  onResetPrimarySession: () => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/**
 * Mlin 内置助理项目的设置弹窗（点击侧边栏 Mlin 项目右侧齿轮打开）。
 *
 * 仅承载微信连接、定时任务与人设规则配置，平时收起，不打断主对话区。
 */
export function MlinSettingsModal({
  open,
  status,
  apiUnavailable,
  onClose,
  onStatusUpdated,
  onResetPrimarySession,
}: MlinSettingsModalProps): JSX.Element | null {
  useUiLocale();
  const [tab, setTab] = useState<MlinSettingsTab>("wechat");
  const [busy, setBusy] = useState(false);

  const [name, setName] = useState("Mlin");
  const [persona, setPersona] = useState("");
  const [rules, setRules] = useState("");

  const [showAddForm, setShowAddForm] = useState(false);
  const [schedTitle, setSchedTitle] = useState("");
  const [schedPrompt, setSchedPrompt] = useState("");
  const [schedKind, setSchedKind] = useState<MlinScheduleKind>("daily");
  const [schedDailyTime, setSchedDailyTime] = useState("09:00");
  const [schedInterval, setSchedInterval] = useState("60");
  const [schedNotifyWechat, setSchedNotifyWechat] = useState(false);
  const [schedNotifyTarget, setSchedNotifyTarget] = useState("");
  const [editingNotifyId, setEditingNotifyId] = useState<string | null>(null);
  const [notifyTargetDraft, setNotifyTargetDraft] = useState("");
  const [schedRunAt, setSchedRunAt] = useState("");
  const [targetProject, setTargetProject] = useState("");
  const [targetSession, setTargetSession] = useState("");
  const [projects, setProjects] = useState<Array<{ id: string; path: string; name: string }>>([]);
  const [sessions, setSessions] = useState<Array<{ sessionId: string; title: string }>>([]);
  const targetPath = targetProject ? projects.find(project => project.id === targetProject)?.path : status?.workspacePath;

  useEffect(() => {
    if (!open || !showAddForm) return;
    let active = true;
    void window.electronAPI.project.list().then(items => {
      if (active) setProjects(items.filter(item => item.exists !== false));
    }).catch(() => {});
    return () => { active = false; };
  }, [open, showAddForm]);

  useEffect(() => {
    setSessions([]);
    if (!open || !showAddForm || !targetPath) return;
    let active = true;
    void window.electronAPI.conv.list(targetPath).then(items => {
      if (active) setSessions(items.filter(item => !item.archivedAt));
    }).catch(() => {});
    return () => { active = false; };
  }, [open, showAddForm, targetPath]);

  useEffect(() => {
    if (!open || tab !== "schedules") return;
    let active = true;
    void window.electronAPI?.mlin?.getStatus().then(next => {
      if (active) onStatusUpdated(next);
    }).catch(() => {});
    return () => { active = false; };
  }, [open, tab, onStatusUpdated]);

  useEffect(() => {
    if (!status) return;
    setName(status.config.name);
    setPersona(status.config.persona);
    setRules(status.config.rules);
  }, [status]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const handleSavePersona = useCallback(async () => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi) {
      toast(uiText("ui.Mlin.restartRequired"));
      return;
    }
    setBusy(true);
    try {
      const next = await mlinApi.updateConfig({ name, persona, rules });
      onStatusUpdated(next);
      toast(uiText("ui.Mlin.savedNotice"));
    } catch (error) {
      toast(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [name, persona, rules, onStatusUpdated]);

  const handleAddSchedule = useCallback(async () => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi) {
      toast(uiText("ui.Mlin.restartRequired"));
      return;
    }
    setBusy(true);
    try {
      const next = await mlinApi.addSchedule({
        title: schedTitle,
        prompt: schedPrompt,
        kind: schedKind,
        dailyTime: schedKind === "daily" ? schedDailyTime : undefined,
        intervalMinutes: schedKind === "interval" ? Number(schedInterval) || 60 : undefined,
        runAt: schedKind === "once" ? new Date(schedRunAt).getTime() : undefined,
        target: targetSession ? { projectId: targetProject || undefined, sessionId: targetSession } : undefined,
        enabled: true,
        notifyWechat: schedNotifyWechat,
        ...(schedNotifyWechat ? { wechatNotifyTarget: schedNotifyTarget } : {}),
      });
      onStatusUpdated(next);
      setSchedTitle("");
      setSchedPrompt("");
      setSchedRunAt("");
      setTargetProject("");
      setTargetSession("");
      setSchedNotifyWechat(false);
      setSchedNotifyTarget("");
      setShowAddForm(false);
      toast(uiText("ui.Mlin.scheduleAdded"));
    } catch (error) {
      toast(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [schedTitle, schedPrompt, schedKind, schedDailyTime, schedInterval, schedNotifyWechat, schedNotifyTarget, schedRunAt, targetProject, targetSession, onStatusUpdated]);

  const handleConfirmNotify = useCallback(async (id: string) => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi || !notifyTargetDraft) return;
    setBusy(true);
    try {
      onStatusUpdated(await mlinApi.updateSchedule(id, { notifyWechat: true, wechatNotifyTarget: notifyTargetDraft }));
      setEditingNotifyId(null);
      setNotifyTargetDraft("");
      toast(uiText("ui.Mlin.savedNotice"));
    } catch (error) {
      toast(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [notifyTargetDraft, onStatusUpdated]);

  const handleDisableNotify = useCallback(async (id: string) => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi) return;
    setBusy(true);
    try {
      onStatusUpdated(await mlinApi.updateSchedule(id, { notifyWechat: false }));
      setEditingNotifyId(null);
      setNotifyTargetDraft("");
    } catch (error) {
      toast(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [onStatusUpdated]);

  const handleToggleSchedule = useCallback(async (id: string, enabled: boolean) => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi) return;
    setBusy(true);
    try {
      onStatusUpdated(await mlinApi.updateSchedule(id, { enabled }));
    } catch (error) {
      toast(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [onStatusUpdated]);

  const handleDeleteSchedule = useCallback(async (id: string) => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi) return;
    setBusy(true);
    try {
      onStatusUpdated(await mlinApi.removeSchedule(id));
    } catch (error) {
      toast(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [onStatusUpdated]);

  const handleRunSchedule = useCallback(async (id: string) => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi) return;
    setBusy(true);
    try {
      const next = await mlinApi.runSchedule(id);
      onStatusUpdated(next);
      toast(uiText("ui.Mlin.scheduleExecuted"));
    } catch (error) {
      toast(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }, [onStatusUpdated]);

  const handleOpenWorkspace = useCallback(async () => {
    const mlinApi = window.electronAPI?.mlin;
    if (!mlinApi) return;
    try {
      await mlinApi.openWorkspace();
    } catch (error) {
      toast(errorMessage(error));
    }
  }, []);

  if (!open) return null;

  const primarySessionId = status?.config.primarySessionId ?? null;
  const workspacePath = status?.workspacePath ?? "";
  const schedules = status?.config.schedules ?? [];
  const wechatTargets = status?.wechatTargets ?? [];
  const configBlocked = Boolean(status?.configError);
  const runningScheduleId = status?.runningScheduleId ?? null;
  const notifyFeedbackText = (outcome: "accepted" | "blocked" | "failed") => uiText(
    outcome === "accepted" ? "ui.Mlin.notifyWechatAccepted" : outcome === "blocked" ? "ui.Mlin.notifyWechatBlocked" : "ui.Mlin.notifyWechatFailed",
  );

  return (
    <div className="no-drag fixed inset-0 z-dialog bg-black/40 flex items-center justify-center modal-overlay" onMouseDown={onClose}>
      <div
        className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl modal-card overflow-hidden flex flex-col"
        style={{ width: 460, maxWidth: "92vw", maxHeight: "82vh" }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-divider shrink-0 bg-[var(--color-surface-alt)]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-text-primary truncate">
              {status?.config.name || "Mlin"}
            </span>
            <span className="text-[length:var(--text-2xs)] px-1.5 py-0.5 rounded-full bg-accent-soft text-accent shrink-0">
              {uiText("ui.Mlin.builtinBadge")}
            </span>
          </div>
          <DialogCloseButton onClick={onClose} />
        </div>

        <div className="px-4 pt-3 pb-2 shrink-0">
          <div className="sb-tabs">
            <SelectionIndicator value={tab} />
            <button type="button" className={`sb-tab ${tab === "wechat" ? "active" : ""}`} aria-pressed={tab === "wechat"} onClick={() => setTab("wechat")}>
              {uiText("ui.Mlin.tabWechat")}
            </button>
            <button type="button" className={`sb-tab ${tab === "schedules" ? "active" : ""}`} aria-pressed={tab === "schedules"} onClick={() => setTab("schedules")}>
              {uiText("ui.Mlin.tabSchedules")}
            </button>
            <button type="button" className={`sb-tab ${tab === "persona" ? "active" : ""}`} aria-pressed={tab === "persona"} onClick={() => setTab("persona")}>
              {uiText("ui.Mlin.tabPersona")}
            </button>
          </div>
        </div>

        {apiUnavailable && (
          <div className="mx-4 mb-2 px-3 py-2 rounded-[var(--radius-lg)] bg-warning-bg text-warning text-xs shrink-0">
            {uiText("ui.Mlin.restartRequired")}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto px-4 pt-1 pb-5 space-y-3">
          {status?.configError && (
            <div role="alert" className="rounded-[var(--radius-lg)] bg-warning-bg text-warning px-3 py-2 text-xs leading-relaxed">
              {uiText("ui.Mlin.configProtectionError", { fileName: status.configError.fileName, code: status.configError.code })}
            </div>
          )}
          {tab === "wechat" && (
            <>
              <div className="rounded-[var(--radius-lg)] border border-border bg-surface-alt p-3 space-y-1.5">
                <div className="text-xs font-medium text-text-primary">{uiText("ui.Mlin.wechatSyncTitle")}</div>
                <div className="text-[length:var(--text-2xs)] text-text-muted leading-relaxed">
                  {uiText("ui.Mlin.wechatSyncDesc")}
                </div>
                <div className="pt-1 flex items-center justify-between gap-2">
                  <span className="text-[length:var(--text-2xs)] text-text-secondary truncate">
                    {primarySessionId
                      ? uiText("ui.Mlin.boundSessionId", { id: primarySessionId.slice(0, 12) })
                      : uiText("ui.Mlin.noBoundSession")}
                  </span>
                  <button
                    type="button"
                    disabled={apiUnavailable}
                    onClick={onResetPrimarySession}
                    className="px-2 py-1 rounded-full border border-border bg-surface hover:bg-surface-hover text-[length:var(--text-2xs)] text-text-primary shrink-0 disabled:opacity-50 transition-colors"
                  >
                    {uiText("ui.Mlin.newPrimary")}
                  </button>
                </div>
              </div>
              <WechatChannelSection />
            </>
          )}

          {tab === "schedules" && (
            <>
              <PrivateActivityLink />
              <div className="flex items-center justify-between gap-2">
                <div className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.Mlin.schedulesHint")}</div>
                <button
                  type="button"
                  disabled={apiUnavailable || configBlocked || busy}
                  onClick={() => setShowAddForm((v) => !v)}
                  className="px-2.5 py-1 rounded-full btn-accent text-[length:var(--text-2xs)] font-medium shrink-0 disabled:opacity-50 transition-colors"
                >
                  {showAddForm ? uiText("common.cancel") : uiText("ui.Mlin.addSchedule")}
                </button>
              </div>

              {showAddForm && (
                <div className="rounded-[var(--radius-lg)] border border-border bg-surface-alt p-3 space-y-2.5">
                  <input
                    className="w-full px-2.5 py-1.5 rounded-[var(--radius-lg)] bg-surface border border-border text-xs text-text-primary"
                    placeholder={uiText("ui.Mlin.scheduleTitlePlaceholder")}
                    value={schedTitle}
                    onChange={(e) => setSchedTitle(e.target.value)}
                  />
                  <textarea
                    rows={3}
                    className="w-full px-2.5 py-1.5 rounded-[var(--radius-lg)] bg-surface border border-border text-xs text-text-primary resize-y"
                    placeholder={uiText("ui.Mlin.schedulePromptPlaceholder")}
                    value={schedPrompt}
                    onChange={(e) => setSchedPrompt(e.target.value)}
                  />
                  <div className="flex items-center gap-2">
                    <select
                      className="px-2 py-1.5 rounded-[var(--radius-lg)] bg-surface border border-border text-xs text-text-primary"
                      value={schedKind}
                      onChange={(e) => setSchedKind(e.target.value as MlinScheduleKind)}
                    >
                      <option value="once">{uiText("mlin.once")}</option>
                      <option value="daily">{uiText("ui.Mlin.scheduleKindDaily")}</option>
                      <option value="interval">{uiText("ui.Mlin.scheduleKindInterval")}</option>
                    </select>
                    {schedKind === "once" ? (
                      <input type="datetime-local" aria-label={uiText("mlin.once")} className="em-input min-w-0 flex-1 px-2 py-1 text-xs"
                        value={schedRunAt} onChange={event => setSchedRunAt(event.target.value)} />
                    ) : schedKind === "daily" ? (
                      <input
                        type="time"
                        className="flex-1 px-2 py-1 rounded-[var(--radius-lg)] bg-surface border border-border text-xs text-text-primary"
                        value={schedDailyTime}
                        onChange={(e) => setSchedDailyTime(e.target.value)}
                      />
                    ) : (
                      <div className="flex-1 flex items-center gap-1.5">
                        <input
                          type="number"
                          min={5}
                          step={5}
                          className="w-20 px-2 py-1 rounded-[var(--radius-lg)] bg-surface border border-border text-xs text-text-primary"
                          value={schedInterval}
                          onChange={(e) => setSchedInterval(e.target.value)}
                        />
                        <span className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.Mlin.minutesUnit")}</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <label>{uiText("mlin.scheduleProject")}
                      <select className="em-input ml-1 px-2 py-1" value={targetProject} onChange={event => {
                        setTargetProject(event.target.value);
                        setTargetSession("");
                        setSessions([]);
                        setSchedNotifyWechat(false);
                        setSchedNotifyTarget("");
                      }}>
                        <option value="">Mlin</option>
                        {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                      </select>
                    </label>
                    <label>{uiText("mlin.scheduleSession")}
                      <select className="em-input ml-1 max-w-56 px-2 py-1" value={targetSession} onChange={event => setTargetSession(event.target.value)}>
                        <option value="">{uiText(targetProject ? "mlin.selectSession" : "mlin.primarySession")}</option>
                        {sessions.map(session => <option key={session.sessionId} value={session.sessionId}>{session.title}</option>)}
                      </select>
                    </label>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-text-secondary cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={schedNotifyWechat}
                      disabled={busy || configBlocked || !wechatTargets.length}
                      onChange={(e) => {
                        setSchedNotifyWechat(e.target.checked);
                        if (!e.target.checked) setSchedNotifyTarget("");
                      }}
                    />
                    <span>{uiText("ui.Mlin.notifyWechatLabel")}</span>
                  </label>
                  {schedNotifyWechat && (
                    <div className="space-y-1.5 text-[length:var(--text-2xs)] text-text-secondary">
                      <label className="block">
                        {uiText("ui.Mlin.notifyWechatTargetLabel")}
                        <select
                          className="mt-1 w-full px-2 py-1 rounded-[var(--radius-lg)] bg-surface border border-border text-xs text-text-primary"
                          value={schedNotifyTarget}
                          onChange={event => setSchedNotifyTarget(event.target.value)}
                        >
                          <option value="">{uiText("ui.Mlin.notifyWechatChooseTarget")}</option>
                          {wechatTargets.map(target => <option key={target.key} value={target.key}>{target.label}</option>)}
                        </select>
                      </label>
                      <div>{uiText("ui.Mlin.notifyWechatFixedHint")}</div>
                    </div>
                  )}
                  {!wechatTargets.length && (
                    <div className="text-[length:var(--text-2xs)] text-text-muted">{uiText("ui.Mlin.notifyWechatNoTargets")}</div>
                  )}
                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={busy || configBlocked || !schedTitle.trim() || !schedPrompt.trim() || (schedKind === "once" && !schedRunAt) || (!!targetProject && !targetSession) || (schedNotifyWechat && !schedNotifyTarget)}
                      onClick={() => void handleAddSchedule()}
                      className="px-3 py-1.5 rounded-full btn-accent text-xs font-medium disabled:opacity-50 transition-colors"
                    >
                      {uiText("ui.Mlin.saveSchedule")}
                    </button>
                  </div>
                </div>
              )}

              {schedules.length === 0 ? (
                <div className="rounded-[var(--radius-lg)] border border-border bg-surface-alt px-3 py-6 text-center text-xs text-text-muted">
                  {uiText("ui.Mlin.emptySchedules")}
                </div>
              ) : (
                <div className="space-y-2">
                  {schedules.map((item) => {
                    const isRunning = runningScheduleId === item.id;
                    const notifyTargetAvailable = !!item.wechatNotify && wechatTargets.some(target => target.key === item.wechatNotify?.targetKey);
                    const editingNotify = editingNotifyId === item.id;
                    return (
                      <div key={item.id} className="rounded-[var(--radius-lg)] border border-border bg-surface-alt p-3 space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-medium text-text-primary truncate">{item.title}</div>
                            <div className="text-[length:var(--text-2xs)] text-text-muted mt-0.5">
                              {item.kind === "once"
                                ? new Date(item.runAt!).toLocaleString() : item.kind === "daily"
                                ? uiText("ui.Mlin.everyDayAt", { time: item.dailyTime ?? "09:00" })
                                : uiText("ui.Mlin.everyMinutes", { minutes: item.intervalMinutes ?? 60 })}
                              {item.notifyWechat ? ` · ${uiText("ui.Mlin.wechatPushBadge")}` : ""}
                            </div>
                          </div>
                          <Toggle
                            checked={item.enabled}
                            disabled={busy || configBlocked}
                            ariaLabel={item.title}
                            onChange={enabled => void handleToggleSchedule(item.id, enabled)}
                          />
                        </div>
                        <div className="text-[length:var(--text-2xs)] text-text-secondary line-clamp-2 whitespace-pre-wrap">
                          {item.prompt}
                        </div>
                        {item.notifyWechat && !editingNotify && (
                          <div className="rounded-[var(--radius-lg)] border border-border bg-surface px-2.5 py-2 flex items-start justify-between gap-2 text-[length:var(--text-2xs)]">
                            <div className={item.wechatNotify && notifyTargetAvailable ? "text-text-secondary" : "text-warning"}>
                              {item.wechatNotify
                                ? notifyTargetAvailable
                                  ? `${wechatTargets.find(target => target.key === item.wechatNotify?.targetKey)?.label ?? ""} · ${uiText("ui.Mlin.notifyWechatBound")}`
                                  : uiText("ui.Mlin.notifyWechatUnavailable")
                                : uiText("ui.Mlin.notifyWechatLegacyPaused")}
                            </div>
                            {!item.managed && (
                              <button
                                type="button"
                                disabled={busy || configBlocked}
                                onClick={() => {
                                  setEditingNotifyId(item.id);
                                  setNotifyTargetDraft(item.wechatNotify && wechatTargets.some(target => target.key === item.wechatNotify?.targetKey) ? item.wechatNotify.targetKey : "");
                                }}
                                className="text-accent hover:underline shrink-0 disabled:opacity-50"
                              >
                                {uiText(item.wechatNotify ? "ui.Mlin.notifyWechatEdit" : "ui.Mlin.notifyWechatReconfirm")}
                              </button>
                            )}
                          </div>
                        )}
                        {editingNotify && (
                          <div className="rounded-[var(--radius-lg)] border border-border bg-surface px-2.5 py-2 space-y-1.5 text-[length:var(--text-2xs)] text-text-secondary">
                            <select
                              className="w-full px-2 py-1 rounded-[var(--radius-lg)] bg-surface border border-border text-xs text-text-primary"
                              aria-label={uiText("ui.Mlin.notifyWechatTargetLabel")}
                              value={notifyTargetDraft}
                              onChange={event => setNotifyTargetDraft(event.target.value)}
                            >
                              <option value="">{uiText("ui.Mlin.notifyWechatChooseTarget")}</option>
                              {wechatTargets.map(target => <option key={target.key} value={target.key}>{target.label}</option>)}
                            </select>
                            <div>{uiText("ui.Mlin.notifyWechatFixedHint")}</div>
                            {!wechatTargets.length && <div className="text-text-muted">{uiText("ui.Mlin.notifyWechatNoTargets")}</div>}
                            <div className="flex flex-wrap justify-end gap-2">
                              <button type="button" disabled={busy || configBlocked} onClick={() => { setEditingNotifyId(null); setNotifyTargetDraft(""); }} className="px-2 py-1 rounded-full border border-border bg-surface text-text-secondary disabled:opacity-50">
                                {uiText("common.cancel")}
                              </button>
                              <button type="button" disabled={busy || configBlocked || !notifyTargetDraft} onClick={() => void handleConfirmNotify(item.id)} className="px-2 py-1 rounded-full btn-accent font-medium disabled:opacity-50">
                                {uiText("ui.Mlin.notifyWechatConfirmSave")}
                              </button>
                              {item.notifyWechat && (
                                <button type="button" disabled={busy || configBlocked} onClick={() => void handleDisableNotify(item.id)} className="px-2 py-1 rounded-full border border-border bg-surface text-text-secondary disabled:opacity-50">
                                  {uiText("ui.Mlin.notifyWechatDisable")}
                                </button>
                              )}
                            </div>
                          </div>
                        )}
                        {!item.notifyWechat && !item.managed && !editingNotify && (
                          <div>
                            <button
                              type="button"
                              disabled={busy || configBlocked || !wechatTargets.length}
                              onClick={() => { setEditingNotifyId(item.id); setNotifyTargetDraft(""); }}
                              className="text-[length:var(--text-2xs)] text-text-secondary hover:text-accent disabled:opacity-50"
                            >
                              {uiText("ui.Mlin.notifyWechatChange")}
                            </button>
                          </div>
                        )}
                        {status?.notificationFeedback?.scheduleId === item.id && (
                          <div className={`text-[length:var(--text-2xs)] ${status.notificationFeedback.outcome === "accepted" ? "text-text-muted" : "text-warning"}`}>
                            {notifyFeedbackText(status.notificationFeedback.outcome)}
                          </div>
                        )}
                        {item.lastRunAt && (
                          <div className={`text-[length:var(--text-2xs)] ${item.lastStatus === "failed" ? "text-danger" : "text-text-muted"}`}>
                            {uiText("ui.Mlin.lastRunAt", { time: new Date(item.lastRunAt).toLocaleString() })}
                            {item.lastSummary ? ` · ${item.lastSummary}` : ""}
                          </div>
                        )}
                        <div className="flex items-center justify-end gap-2 pt-0.5">
                          <button
                            type="button"
                            disabled={busy || configBlocked || Boolean(runningScheduleId)}
                            onClick={() => void handleRunSchedule(item.id)}
                            className="text-[length:var(--text-2xs)] text-accent hover:underline disabled:opacity-50"
                          >
                            {isRunning ? uiText("ui.Mlin.runningSchedule") : uiText("ui.Mlin.runNow")}
                          </button>
                          <button
                            type="button"
                            disabled={busy || configBlocked}
                            onClick={() => void handleDeleteSchedule(item.id)}
                            className="text-[length:var(--text-2xs)] text-text-secondary hover:text-danger disabled:opacity-50"
                          >
                            {uiText("ui.Mlin.deleteSchedule")}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {tab === "persona" && (
            <div className="space-y-3">
              {/* 形象：侧栏头像与聊天区悬浮伙伴共用，存于本地界面偏好 */}
              <div className="space-y-1">
                <span className="text-xs font-medium text-text-primary block">{uiText("ui.Mlin.appearanceLabel")}</span>
                <PartnerPicker compact />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-text-primary block">{uiText("ui.Mlin.nameLabel")}</label>
                <input
                  className="w-full px-2.5 py-1.5 rounded-[var(--radius-lg)] bg-surface-alt border border-border text-xs text-text-primary"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-text-primary block">{uiText("ui.Mlin.personaLabel")}</label>
                <textarea
                  rows={5}
                  className="w-full px-2.5 py-1.5 rounded-[var(--radius-lg)] bg-surface-alt border border-border text-xs text-text-primary leading-relaxed resize-y"
                  value={persona}
                  onChange={(e) => setPersona(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium text-text-primary block">{uiText("ui.Mlin.rulesLabel")}</label>
                <textarea
                  rows={4}
                  className="w-full px-2.5 py-1.5 rounded-[var(--radius-lg)] bg-surface-alt border border-border text-xs text-text-primary leading-relaxed resize-y"
                  value={rules}
                  onChange={(e) => setRules(e.target.value)}
                />
              </div>

              <div className="rounded-[var(--radius-lg)] border border-border bg-surface-alt p-2.5 space-y-1.5">
                <div className="text-[length:var(--text-2xs)] font-medium text-text-primary">{uiText("ui.Mlin.workspaceDirLabel")}</div>
                <div className="text-[length:var(--text-2xs)] text-text-muted break-all">{workspacePath}</div>
                <button
                  type="button"
                  disabled={apiUnavailable}
                  onClick={() => void handleOpenWorkspace()}
                  className="text-[length:var(--text-2xs)] text-accent hover:underline disabled:opacity-50"
                >
                  {uiText("ui.Mlin.openWorkspaceDir")}
                </button>
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  disabled={busy || apiUnavailable || configBlocked}
                  onClick={() => void handleSavePersona()}
                  className="px-3.5 py-1.5 rounded-full btn-accent text-xs font-medium disabled:opacity-50 transition-colors"
                >
                  {uiText("ui.Mlin.saveConfig")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
