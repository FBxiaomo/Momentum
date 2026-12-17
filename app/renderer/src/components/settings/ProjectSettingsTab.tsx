import { RoundedIcon } from "../ui/RoundedIcon";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MemoryDocument } from "@shared/memory";
import { appText, uiText, uiI18n, useUiLocale } from "../../lib/i18n";
import { confirmDialog } from "../ui/ConfirmDialog";
import { toast } from "../ui/Toast";
import { Toggle } from "../ui/Toggle";

interface ProjectSettingsTabProps {
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  onProjectNameChanged?: (id: string, name: string) => void;
  onDeleteProject?: (projectId: string) => void;
  onRequestClose?: () => void;
}

interface SkillRow {
  name: string;
  description: string;
  path: string;
  level: "builtin" | "global" | "project";
  enabled: boolean;
}

interface RuleRow {
  name: string;
  path: string;
  tokens: number;
}

interface PluginRow {
  id: string;
  kind: "extension" | "mcp";
  name: string;
  description: string;
  scope: "global" | "project";
  enabled: boolean;
  path?: string;
  fingerprint?: string;
}

interface ArchivedSessionRow {
  sessionId: string;
  title: string;
  archivedAt: number;
}

const RULE_CANDIDATES = ["AGENTS.md", "CLAUDE.md", ".momentum/rules.md"] as const;
const TOKEN_BUDGET = 20_000;

function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 3.5));
}

function joinPath(base: string, rel: string): string {
  const sep = base.includes("\\") ? "\\" : "/";
  const cleanBase = base.replace(/[\\/]+$/, "");
  return `${cleanBase}${sep}${rel.replace(/\//g, sep)}`;
}

function folderLabel(projectPath: string): string {
  const name = projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath;
  return `${name}/`;
}

/** 归档时间（按当前界面语言格式化，仅日期） */
function formatArchivedDate(ts: number): string {
  if (!ts) return "";
  return new Date(ts).toLocaleDateString(uiI18n.language, { year: "numeric", month: "2-digit", day: "2-digit" });
}

export function ProjectSettingsTab({
  projectId,
  projectName,
  projectPath,
  onProjectNameChanged,
  onDeleteProject,
  onRequestClose,
}: ProjectSettingsTabProps): JSX.Element {
  useUiLocale();
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [rules, setRules] = useState<RuleRow[]>([]);
  const [plugins, setPlugins] = useState<PluginRow[]>([]);
  const [conversationCount, setConversationCount] = useState<number>(0);
  const [archivedSessions, setArchivedSessions] = useState<ArchivedSessionRow[]>([]);
  const [loading, setLoading] = useState<boolean>(false);

  const [skillsOpen, setSkillsOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [pluginsOpen, setPluginsOpen] = useState(true);
  const [nameDraft, setNameDraft] = useState<string | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [renameError, setRenameError] = useState(false);
  const nameSaveLock = useRef(false);
  const removalLock = useRef(false);
  const [removing, setRemoving] = useState(false);

  // 当前项目独立记忆文档状态（与全局记忆及其他项目严格隔离）
  const [projectMemoryDoc, setProjectMemoryDoc] = useState<MemoryDocument | null>(null);
  const [projectMemoryError, setProjectMemoryError] = useState("");
  const [memoryEditing, setMemoryEditing] = useState<MemoryDocument | null>(null);
  const [memoryDraft, setMemoryDraft] = useState("");
  const [memoryEditBusy, setMemoryEditBusy] = useState(false);
  const [memoryEditError, setMemoryEditError] = useState("");
  const memoryActive = useRef(true);

  const reloadProjectMemory = useCallback(async () => {
    if (!projectId) {
      setProjectMemoryDoc(null);
      setProjectMemoryError("");
      return;
    }
    try {
      const doc = await window.electronAPI.memory.readDocument(projectId);
      if (!memoryActive.current) return;
      setProjectMemoryDoc(doc);
      setProjectMemoryError("");
    } catch (cause) {
      if (!memoryActive.current) return;
      setProjectMemoryError(appText(cause instanceof Error ? cause.message : String(cause)));
    }
  }, [projectId]);

  useEffect(() => {
    memoryActive.current = true;
    setMemoryEditing(null);
    setMemoryEditError("");
    void reloadProjectMemory();
    const off = window.electronAPI.memory.onChanged(() => {
      void reloadProjectMemory();
    });
    return () => {
      memoryActive.current = false;
      off();
    };
  }, [reloadProjectMemory]);

  const startEditingProjectMemory = async () => {
    if (!projectId) return;
    setMemoryEditBusy(true);
    setMemoryEditError("");
    try {
      const snapshot = await window.electronAPI.memory.readEditableDocument(projectId);
      if (!memoryActive.current) return;
      setMemoryEditing(snapshot);
      setMemoryDraft(snapshot.content);
    } catch (cause) {
      if (memoryActive.current) setMemoryEditError(appText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      if (memoryActive.current) setMemoryEditBusy(false);
    }
  };

  const saveProjectMemoryEdit = async () => {
    if (!projectId || !memoryEditing) return;
    setMemoryEditBusy(true);
    setMemoryEditError("");
    try {
      await window.electronAPI.memory.saveDocument(memoryDraft, memoryEditing.hash, projectId);
      if (!memoryActive.current) return;
      setMemoryEditing(null);
      await reloadProjectMemory();
    } catch (cause) {
      if (memoryActive.current) setMemoryEditError(appText(cause instanceof Error ? cause.message : String(cause)));
    } finally {
      if (memoryActive.current) setMemoryEditBusy(false);
    }
  };

  const loadData = useCallback(async () => {
    if (!projectPath) return;
    setLoading(true);
    try {
      const [skillList, mcpList, extList, convList, ruleResults] = await Promise.all([
        window.electronAPI.skill.list(projectPath).catch(() => []),
        window.electronAPI.mcp.list(projectPath).catch(() => []),
        window.electronAPI.piExtension.list(projectPath).catch(() => []),
        window.electronAPI.conv.list(projectPath).catch(() => []),
        Promise.all(
          RULE_CANDIDATES.map(async (rel): Promise<RuleRow | null> => {
            const fullPath = joinPath(projectPath, rel);
            try {
              const res = await window.electronAPI.file.readContent(fullPath);
              if (res && res.ok) {
                return { name: rel, path: fullPath, tokens: estimateTokens(res.content) };
              }
            } catch { /* ignore missing rule file */ }
            return null;
          }),
        ),
      ]);

      setSkills(
        skillList.map((item) => ({
          name: item.name,
          description: item.description,
          path: item.path,
          level: item.level,
          enabled: item.enabled,
        })),
      );

      setRules(ruleResults.filter((item): item is RuleRow => item !== null));

      const mergedPlugins: PluginRow[] = [
        ...extList.map((ext): PluginRow => ({
          id: ext.id,
          kind: "extension",
          name: ext.name,
          description: ext.source || ext.path,
          scope: ext.scope === "project" ? "project" : "global",
          enabled: ext.approved && ext.status !== "disabled",
          path: ext.path,
          fingerprint: ext.fingerprint,
        })),
        ...mcpList.map((mcp): PluginRow => ({
          id: `mcp:${mcp.name}`,
          kind: "mcp",
          name: mcp.name,
          description: mcp.url || [mcp.command, ...(mcp.args ?? [])].filter(Boolean).join(" ") || mcp.type,
          scope: mcp.scope === "user" ? "global" : "project",
          enabled: mcp.enabled,
        })),
      ];
      setPlugins(mergedPlugins);

      // 删除提示里的对话数包含已归档会话：删除项目时它们会一并移除
      setConversationCount(convList.length);
      setArchivedSessions(
        convList
          .filter((conversation) => conversation.archivedAt)
          .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0))
          .map((conversation) => ({
            sessionId: conversation.sessionId,
            title: conversation.title,
            archivedAt: conversation.archivedAt ?? 0,
          })),
      );
    } finally {
      setLoading(false);
    }
  }, [projectPath]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const rulesTokens = useMemo(() => rules.reduce((sum, r) => sum + r.tokens, 0), [rules]);
  const skillsTokens = useMemo(
    () => skills.filter((s) => s.enabled).reduce((sum, s) => sum + estimateTokens(`${s.name} ${s.description}`), 0),
    [skills],
  );
  const pluginsTokens = useMemo(
    () => plugins.filter((p) => p.enabled).reduce((sum, p) => sum + estimateTokens(`${p.name} ${p.description}`), 0),
    [plugins],
  );
  const otherTokens = skillsTokens + pluginsTokens;
  const rulesPct = Math.min(100, Number(((rulesTokens / TOKEN_BUDGET) * 100).toFixed(1)));
  const otherPct = Math.min(100, Number(((otherTokens / TOKEN_BUDGET) * 100).toFixed(1)));
  const skillsPct = Math.min(100, Number(((skillsTokens / TOKEN_BUDGET) * 100).toFixed(1)));
  const pluginsPct = Math.min(100, Number(((pluginsTokens / TOKEN_BUDGET) * 100).toFixed(1)));

  const handleToggleSkill = useCallback(async (skill: SkillRow, enabled: boolean) => {
    setSkills((prev) => prev.map((item) => (item.name === skill.name ? { ...item, enabled } : item)));
    try {
      await window.electronAPI.skill.toggle(skill.name, enabled);
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error ?? "")));
      void loadData();
    }
  }, [loadData]);

  const handleTogglePlugin = useCallback(async (plugin: PluginRow, enabled: boolean) => {
    setPlugins((prev) => prev.map((item) => (item.id === plugin.id ? { ...item, enabled } : item)));
    try {
      if (plugin.kind === "mcp") {
        await window.electronAPI.mcp.toggle(plugin.name, enabled);
      } else if (plugin.fingerprint) {
        await window.electronAPI.piExtension.approve(plugin.id, plugin.fingerprint, enabled, projectPath);
      }
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error ?? "")));
      void loadData();
    }
  }, [loadData, projectPath]);

  const handleRevealPath = useCallback(async (targetPath: string) => {
    try {
      await window.electronAPI.shell.revealInFolder(targetPath);
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error ?? "")));
    }
  }, []);

  /** 恢复归档会话：取消归档标记并从本页列表移除，会话回到正常会话列表 */
  const restoreArchivedSession = async (session: ArchivedSessionRow) => {
    try {
      await window.electronAPI.conv.unarchiveSession(session.sessionId);
      setArchivedSessions((prev) => prev.filter((item) => item.sessionId !== session.sessionId));
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error ?? "")));
    }
  };

  const handleDelete = useCallback(async (complete: boolean) => {
    if (!projectId || !projectPath || removalLock.current) return;
    removalLock.current = true;
    setRemoving(true);
    try {
      const name = projectName || projectPath;
      const ok = await confirmDialog(complete ? {
        title: uiText("ui.ProjectSettings.deleteCompletely"),
        message: uiText("ui.ProjectSettings.confirmDeleteCompletely", { name, path: projectPath }),
        confirmText: uiText("ui.ProjectSettings.deleteCompletely"),
        danger: true,
      } : {
        title: uiText("ui.ProjectTree.deleteProject"),
        message: uiText("ui.ProjectTree.confirmDeleteProject", { name }),
        confirmText: uiText("common.remove"),
        warning: true,
      });
      if (!ok) return;
      if (complete) {
        await window.electronAPI.project.deleteCompletely(projectId, projectPath);
      } else {
        await window.electronAPI.project.delete(projectId);
      }
      onDeleteProject?.(projectId);
      onRequestClose?.();
    } catch (error) {
      toast(appText(error instanceof Error ? error.message : String(error ?? "")));
    } finally {
      removalLock.current = false;
      setRemoving(false);
    }
  }, [projectId, projectName, projectPath, onDeleteProject, onRequestClose]);

  if (!projectPath) {
    return (
      <div className="ps-empty">
        {uiText("ui.ProjectSettings.noProject")}
      </div>
    );
  }

  const displayName = projectName || projectPath.split(/[\\/]/).filter(Boolean).pop() || projectPath;
  const nextName = nameDraft?.trim() ?? "";
  const validName = !!nextName && nextName.length <= 120 && !/[\x00-\x1f\x7f]/.test(nextName) && nextName !== displayName;
  const saveName = async () => {
    if (!projectId || nameSaveLock.current || !validName) return;
    nameSaveLock.current = true;
    setSavingName(true);
    setRenameError(false);
    try {
      const updated = await window.electronAPI.project.update(projectId, {name:nextName});
      if (!updated || updated.id !== projectId || updated.name !== nextName) throw new Error("Project display name was not updated");
      onProjectNameChanged?.(projectId,updated.name);
      setNameDraft(null);
    } catch {
      setRenameError(true);
    } finally {
      nameSaveLock.current = false;
      setSavingName(false);
    }
  };
  const scopeLabel = (scope: "global" | "project" | "builtin"): string => {
    if (scope === "project") return uiText("ui.ProjectSettings.scopeProject");
    if (scope === "builtin") return uiText("ui.ProjectSettings.scopeBuiltin");
    return uiText("ui.ProjectSettings.scopeGlobal");
  };

  return (
    <div className="ps-root">
      {/* 项目名称与编辑入口 */}
      <div className="ps-header">
        <div className="ps-title-row">
          <h3 className="ps-project-title">{displayName}</h3>
          {projectId && nameDraft === null && <button type="button" className="ps-link-btn shrink-0" data-project-rename-display
            onClick={() => { setRenameError(false); setNameDraft(displayName); }}>
            {uiText("ui.ProjectSettings.renameDisplayName")}
          </button>}
        </div>
        <p className="ps-subtitle">{uiText("ui.ProjectSettings.subtitle")}</p>
        {nameDraft !== null && <form data-project-rename-form className="mt-3 grid gap-2" onSubmit={event=>{event.preventDefault();void saveName();}}
          onKeyDown={event=>{if(event.key==="Escape" && !savingName){event.stopPropagation();setNameDraft(null);}}}>
          <label className="grid gap-1 text-xs text-text-secondary">
            {uiText("ui.ProjectSettings.displayName")}
            <input data-project-display-name autoFocus type="text" className="em-input w-full max-w-md" value={nameDraft} maxLength={120}
              disabled={savingName} onChange={event=>{setNameDraft(event.target.value);setRenameError(false);}} />
          </label>
          <p className="text-xs text-text-secondary">{uiText("ui.ProjectSettings.displayNameHelp")}</p>
          {renameError && <p role="alert" className="text-xs text-fail">{uiText("ui.ProjectPage.couldNotRename")}</p>}
          <div className="flex gap-2"><button type="submit" className="settings-action btn-accent" disabled={savingName || !validName}>
            {uiText(savingName ? "ui.ProjectSettings.renameSaving" : "ui.AgentTemplateSettings.save")}
          </button><button type="button" className="ps-link-btn" disabled={savingName} onClick={()=>setNameDraft(null)}>{uiText("common.cancel")}</button></div>
        </form>}
      </div>

      {/* 文件夹区域 */}
      <div className="ps-section">
        <div className="ps-section-label">{uiText("ui.ProjectSettings.folders")}</div>
        <div className="ps-folder-card">
          <div className="ps-folder-row">
            <RoundedIcon name="folder" className="shrink-0 text-text-secondary" />
            <div className="ps-folder-info">
              <div className="ps-folder-name">{folderLabel(projectPath)}</div>
              <div className="ps-folder-path" title={projectPath}>{projectPath}</div>
            </div>
            <button
              type="button"
              className="ps-icon-btn"
              title={uiText("ui.ProjectSettings.openFolder")}
              aria-label={uiText("ui.ProjectSettings.openFolder")}
              onClick={() => void handleRevealPath(projectPath)}
            >
              <RoundedIcon name="external" size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* 项目独立记忆区 */}
      {projectId && (
        <div className="ps-section">
          <div className="ps-section-label">{uiText("ui.ProjectSettings.projectMemory")}</div>
          <div className="ps-budget-card flex flex-col gap-2 text-xs">
            <p className="ps-budget-hint">{uiText("ui.ProjectSettings.projectMemoryHint")}</p>
            <textarea
              readOnly={!memoryEditing || memoryEditBusy}
              aria-label={uiText("ui.ProjectSettings.projectMemory")}
              aria-busy={!projectMemoryDoc && !projectMemoryError}
              spellCheck={false}
              rows={8}
              value={memoryEditing ? memoryDraft : (projectMemoryDoc?.content ?? "")}
              onChange={(event) => setMemoryDraft(event.target.value)}
              className="em-input em-content-input w-full resize-y px-3 py-2 text-text-primary"
            />
            {memoryEditing && <p className="text-text-secondary">{uiText("ui.ProjectSettings.projectMemoryEditHelp")}</p>}
            {memoryEditError && <p role="alert" className="text-danger break-words whitespace-pre-wrap">{memoryEditError}</p>}
            {projectMemoryError && <p role="alert" className="text-danger break-words whitespace-pre-wrap">{projectMemoryError}</p>}
            <div className="flex gap-2">
              {memoryEditing ? (
                <>
                  <button
                    type="button"
                    className="settings-action btn-accent"
                    disabled={memoryEditBusy || memoryDraft === memoryEditing.content}
                    onClick={() => void saveProjectMemoryEdit()}
                  >
                    {uiText("common.confirm")}
                  </button>
                  <button
                    type="button"
                    className="settings-action" data-tone="quiet"
                    disabled={memoryEditBusy}
                    onClick={() => { setMemoryEditing(null); setMemoryEditError(""); }}
                  >
                    {uiText("common.cancel")}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="settings-action"
                  disabled={!projectMemoryDoc || memoryEditBusy}
                  onClick={() => void startEditingProjectMemory()}
                >
                  {uiText("ui.ProjectSettings.editProjectMemory")}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 自定义项与 Token 用量 */}
      <div className="ps-section">
        <div className="ps-section-label">{uiText("ui.ProjectSettings.customizations")}</div>
        <div className="ps-budget-card">
          <p className="ps-budget-hint">{uiText("ui.ProjectSettings.budgetHint")}</p>

          <div className="ps-meter">
            <div className="ps-meter-head">
              <span>{uiText("ui.ProjectSettings.rules")}</span>
              <span className="ps-meter-val">
                {uiText("ui.ProjectSettings.tokensUsed", {
                  used: rulesTokens.toLocaleString(),
                  budget: TOKEN_BUDGET.toLocaleString(),
                  percent: rulesPct,
                })}
              </span>
            </div>
            <div className="ps-meter-track">
              <div className="ps-meter-fill is-rules" style={{ width: `${Math.max(rulesTokens > 0 ? 1.5 : 0, rulesPct)}%` }} />
            </div>
          </div>

          <div className="ps-meter">
            <div className="ps-meter-head">
              <span>{uiText("ui.ProjectSettings.otherCustomizations")}</span>
              <span className="ps-meter-val">
                {uiText("ui.ProjectSettings.tokensUsed", {
                  used: otherTokens.toLocaleString(),
                  budget: TOKEN_BUDGET.toLocaleString(),
                  percent: otherPct,
                })}
              </span>
            </div>
            <div className="ps-meter-track">
              <div className="ps-meter-fill is-other" style={{ width: `${Math.max(otherTokens > 0 ? 1.5 : 0, otherPct)}%` }} />
            </div>
          </div>

          <div className="ps-breakdowns">
            <div className="ps-breakdown-row">
              <span className="ps-breakdown-label">
                <span className="ps-dot is-rules" aria-hidden="true" />
                {uiText("ui.ProjectSettings.breakdownRules", { tokens: rulesTokens.toLocaleString(), percent: rulesPct })}
              </span>
              <button type="button" className="ps-link-btn" onClick={() => setRulesOpen((v) => !v)}>
                {rulesOpen ? uiText("ui.ProjectSettings.hideBreakdowns") : uiText("ui.ProjectSettings.showBreakdowns", { count: rules.length })}
              </button>
            </div>
            <div className="ps-breakdown-row">
              <span className="ps-breakdown-label">
                <span className="ps-dot is-skills" aria-hidden="true" />
                {uiText("ui.ProjectSettings.breakdownSkills", { tokens: skillsTokens.toLocaleString(), percent: skillsPct })}
              </span>
              <button type="button" className="ps-link-btn" onClick={() => setSkillsOpen((v) => !v)}>
                {skillsOpen ? uiText("ui.ProjectSettings.hideBreakdowns") : uiText("ui.ProjectSettings.showBreakdowns", { count: skills.filter((s) => s.enabled).length })}
              </button>
            </div>
            {plugins.length > 0 && (
              <div className="ps-breakdown-row">
                <span className="ps-breakdown-label">
                  <span className="ps-dot is-plugins" aria-hidden="true" />
                  {uiText("ui.ProjectSettings.breakdownPlugins", { tokens: pluginsTokens.toLocaleString(), percent: pluginsPct })}
                </span>
                <button type="button" className="ps-link-btn" onClick={() => setPluginsOpen((v) => !v)}>
                  {pluginsOpen ? uiText("ui.ProjectSettings.hideBreakdowns") : uiText("ui.ProjectSettings.showBreakdowns", { count: plugins.length })}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Skills 折叠区 */}
        <div className="ps-accordion">
          <button type="button" className="ps-accordion-trigger" aria-expanded={skillsOpen} onClick={() => setSkillsOpen((v) => !v)}>
            <span>{uiText("ui.ProjectSettings.skills")}</span>
            <span className="ps-count-badge">{skills.length}</span>
            <svg className={`ps-chevron${skillsOpen ? " is-open" : ""}`} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
          <div className="md-fold" inert={!skillsOpen}>
            <div><div className="ps-list-card">
              {loading && skills.length === 0 ? (
                <div className="ps-list-empty">{uiText("ui.MobileWebTab.loading")}</div>
              ) : skills.length === 0 ? (
                <div className="ps-list-empty">{uiText("ui.ProjectSettings.emptySkills")}</div>
              ) : (
                skills.map((skill) => (
                  <div key={`${skill.level}:${skill.name}`} className="ps-item-row">
                    <div className="ps-item-main">
                      <div className="ps-item-head">
                        <span className="ps-item-name">{skill.name}</span>
                        <span className="ps-scope-tag">{scopeLabel(skill.level)}</span>
                      </div>
                      {skill.description && <div className="ps-item-desc">{skill.description}</div>}
                    </div>
                    <Toggle checked={skill.enabled} onChange={(next) => void handleToggleSkill(skill, next)} ariaLabel={skill.name} />
                  </div>
                ))
              )}
            </div></div>
          </div>
        </div>

        {/* Rules 折叠区 */}
        <div className="ps-accordion">
          <button type="button" className="ps-accordion-trigger" aria-expanded={rulesOpen} onClick={() => setRulesOpen((v) => !v)}>
            <span>{uiText("ui.ProjectSettings.rules")}</span>
            <span className="ps-count-badge">{rules.length}</span>
            <svg className={`ps-chevron${rulesOpen ? " is-open" : ""}`} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
          <div className="md-fold" inert={!rulesOpen}>
            <div><div className="ps-list-card">
              {rules.length === 0 ? (
                <div className="ps-list-empty">{uiText("ui.ProjectSettings.emptyRules")}</div>
              ) : (
                rules.map((rule) => (
                  <div key={rule.path} className="ps-item-row">
                    <div className="ps-item-main">
                      <div className="ps-item-head">
                        <span className="ps-item-name">{rule.name}</span>
                        <span className="ps-scope-tag">{scopeLabel("project")}</span>
                      </div>
                      <div className="ps-item-desc">{rule.tokens.toLocaleString()} tokens</div>
                    </div>
                    <button
                      type="button"
                      className="ps-icon-btn"
                      title={uiText("ui.ProjectSettings.openFolder")}
                      aria-label={uiText("ui.ProjectSettings.openFolder")}
                      onClick={() => void handleRevealPath(rule.path)}
                    >
                      <RoundedIcon name="external" size={14} />
                    </button>
                  </div>
                ))
              )}
            </div></div>
          </div>
        </div>

        {/* Plugins / MCP 折叠区 */}
        <div className="ps-accordion">
          <button type="button" className="ps-accordion-trigger" aria-expanded={pluginsOpen} onClick={() => setPluginsOpen((v) => !v)}>
            <span>{uiText("ui.ProjectSettings.plugins")}</span>
            <span className="ps-count-badge">{plugins.length}</span>
            <svg className={`ps-chevron${pluginsOpen ? " is-open" : ""}`} width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
          <div className="md-fold" inert={!pluginsOpen}>
            <div><div className="ps-list-card">
              {plugins.length === 0 ? (
                <div className="ps-list-empty">{uiText("ui.ProjectSettings.emptyPlugins")}</div>
              ) : (
                plugins.map((plugin) => (
                  <div key={plugin.id} className="ps-item-row">
                    <div className="ps-item-main">
                      <div className="ps-item-head">
                        <span className="ps-item-name">{plugin.name}</span>
                        <span className="ps-scope-tag">{scopeLabel(plugin.scope)}</span>
                      </div>
                      {plugin.description && <div className="ps-item-desc">{plugin.description}</div>}
                    </div>
                    <Toggle checked={plugin.enabled} onChange={(next) => void handleTogglePlugin(plugin, next)} ariaLabel={plugin.name} />
                  </div>
                ))
              )}
            </div></div>
          </div>
        </div>
      </div>

      {/* 已归档会话：不进会话列表，可在此随时恢复 */}
      <div className="ps-section">
        <div className="ps-section-label">{uiText("ui.ProjectSettings.archivedSessions")}</div>
        <div className="ps-list-card">
          {loading && archivedSessions.length === 0 ? (
            <div className="ps-list-empty">{uiText("ui.MobileWebTab.loading")}</div>
          ) : archivedSessions.length === 0 ? (
            <div className="ps-list-empty">{uiText("sessions.noArchives")}</div>
          ) : (
            archivedSessions.map((session) => (
              <div key={session.sessionId} className="ps-item-row">
                <div className="ps-item-main">
                  <div className="ps-item-head">
                    <span className="ps-item-name">{appText(session.title || uiText("ui.App.newSession"))}</span>
                  </div>
                  <div className="ps-item-desc">
                    {uiText("ui.ProjectSettings.archivedAt", { date: formatArchivedDate(session.archivedAt) })}
                  </div>
                </div>
                <button
                  type="button"
                  className="settings-action settings-action--compact"
                  aria-label={`${uiText("sessions.restore")} ${appText(session.title || uiText("ui.App.newSession"))}`}
                  onClick={() => void restoreArchivedSession(session)}
                >
                  {uiText("sessions.restore")}
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      {/* 危险操作区 */}
      {projectId && (
        <div className="ps-section">
          <div className="ps-section-label">{uiText("ui.ProjectSettings.dangerZone")}</div>
          <div className="ps-danger-card" data-tone="warning">
            <div className="ps-danger-info">
              <div className="ps-danger-title">{uiText("ui.ProjectTree.deleteProject")}</div>
              <div className="ps-danger-desc">
                {uiText("ui.ProjectSettings.deleteProjectDesc", { name: displayName, count: conversationCount })}
              </div>
            </div>
            <button type="button" className="ps-danger-btn" disabled={removing} onClick={() => void handleDelete(false)}>
              {uiText("ui.ProjectTree.deleteProject")}
            </button>
          </div>
          <div className="ps-danger-card">
            <div className="ps-danger-info">
              <div className="ps-danger-title">{uiText("ui.ProjectSettings.deleteCompletely")}</div>
              <div className="ps-danger-desc">{uiText("ui.ProjectSettings.deleteCompletelyDesc")}</div>
            </div>
            <button type="button" className="ps-danger-btn" disabled={removing} onClick={() => void handleDelete(true)}>
              {uiText("ui.ProjectSettings.deleteCompletely")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
