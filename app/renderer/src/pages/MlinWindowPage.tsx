import { MlinApprovalNotice, MlinTaskSettings } from "../components/mlin/MlinLocalActivity";
import { SquadNotice } from "../components/squad/SquadNotice";
import { useEffect, useState, type CSSProperties } from "react";
import { appText, uiText, useUiLocale } from "../lib/i18n";
import { useUiPatchBlocker } from "../lib/ui-patch-state";
import { ChatPanel } from "../components/ChatPanel";
import { WindowControls } from "../components/WindowControls";
import { toast } from "../components/ui/Toast";
import type { MlinStatus } from "@shared/mlin";

/**
 * Mlin 的独立聊天窗口，与主窗口标签共享会话和猫猫偏好。
 *
 * 与主窗口里的 Mlin 标签页共用同一条主会话：这里只承载对话本身（无侧栏、无文件树），
 * 窗口由主进程 `window:open-mlin` 打开或复用。
 */
export function MlinWindowPage(): JSX.Element {
  useUiLocale();
  const [status, setStatus] = useState<MlinStatus | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [taskSettingsOpen, setTaskSettingsOpen] = useState(false);
  const [topic, setTopic] = useState<{ token: number; sessionId?: string }>();
  useUiPatchBlocker(!!topic || taskSettingsOpen);
  const [topics, setTopics] = useState<Array<{ sessionId: string; title: string }>>([]);
  // 独立窗没有标签条，固定一个本地 tabId 供 ChatPanel 回绑会话
  const [tabId] = useState(() => `mlin-window-${Date.now()}`);

  useEffect(() => {
    const api = window.electronAPI?.mlin;
    if (!api?.getStatus) {
      setUnavailable(true);
      return;
    }
    void api.getStatus().then(setStatus).catch((error: unknown) => {
      toast(appText(error instanceof Error ? error.message : String(error)));
      setUnavailable(true);
    });
    return api.onStatusChanged?.(setStatus);
  }, []);

  useEffect(() => {
    document.title = status?.config.name ?? "Mlin";
  }, [status?.config.name]);

  const workspace = status?.workspacePath;
  const mainSession = status?.config.primarySessionId;
  useEffect(() => {
    if (!workspace) return;
    let active = true;
    const refresh = () => void window.electronAPI.conv.list(workspace).then(items => {
      if (active) setTopics(items.filter(item => !item.archivedAt));
    }).catch(() => {});
    refresh();
    const off = window.electronAPI.agent.onExit(refresh);
    return () => { active = false; off(); };
  }, [workspace, mainSession]);

  const handleSessionCreated = (sessionId: string) => {
    if (topic) {
      setTopic(current => current?.token === topic.token ? { ...current, sessionId } : current);
      return;
    }
    void window.electronAPI?.mlin?.setPrimarySession?.(sessionId)
      .then(setStatus)
      .catch((error: unknown) => toast(appText(error instanceof Error ? error.message : String(error))));
  };

  const name = status?.config.name ?? "Mlin";

  return (
    <div className="flex h-screen flex-col bg-sidebar">
      {/* Windows 自绘窗口按钮 + 拖拽区（独立窗无标签条，这里单独提供） */}
      <div className="tabbar-v3" style={{ WebkitAppRegion: "drag" } as CSSProperties}>
        <WindowControls />
        <span className="tabbar-project-name mlin-window-title">{name}</span>
      {status && <div className="mlin-title-topics">
        <select aria-label={uiText("mlin.topics")} className="em-input min-w-0 max-w-[60%] px-2 py-1"
          value={topic?.sessionId ?? (topic ? "new" : "")}
          onChange={event => setTopic(event.target.value ? { token: Date.now(), sessionId: event.target.value } : undefined)}>
          <option value="">{uiText("mlin.primarySession")}</option>
          {topic && !topic.sessionId && <option value="new" disabled>{uiText("mlin.newTopic")}</option>}
          {topic?.sessionId && !topics.some(item => item.sessionId === topic.sessionId) &&
            <option value={topic.sessionId}>{uiText("mlin.newTopic")}</option>}
          {topics.filter(item => item.sessionId !== mainSession).map(item =>
            <option value={item.sessionId} key={item.sessionId}>{item.title}</option>)}
        </select>
        <button type="button" className="mlin-title-topic-new" aria-label={uiText("mlin.newTopic")} title={uiText("mlin.newTopic")} onClick={() => setTopic({ token: Date.now() })}><span aria-hidden="true">＋</span></button>
        <button type="button" data-mlin-task-settings className="mlin-title-topic-new" aria-label={uiText("mlin.settings.tasks")} title={uiText("mlin.settings.tasks")} onClick={() => setTaskSettingsOpen(true)}><span aria-hidden="true">⚙</span></button>
      </div>}
      </div>
      <MlinTaskSettings open={taskSettingsOpen} onOpenChange={setTaskSettingsOpen} />

      {unavailable ? (
        <div className="flex flex-1 items-center justify-center px-6 text-sm text-text-secondary">
          {uiText("ui.Mlin.restartRequired")}
        </div>
      ) : status ? (
        <><MlinApprovalNotice /><SquadNotice standalone /><div className="relative flex-1 min-h-0"><ChatPanel
          key={topic?.token ?? "primary"}
          active isMlinChat mlinName={name}
          projectPath={status.workspacePath}
          draftScope={topic ? "mlin-new-topic" : "mlin"}
          sessionId={topic ? topic.sessionId : (status.config.primarySessionId ?? undefined)}
          tabId={topic ? `${tabId}-${topic.token}` : tabId}
          onSessionCreated={handleSessionCreated}
        /></div></>
      ) : (
        <div className="flex flex-1 items-center justify-center text-xs text-text-secondary">
          {uiText("ui.MobileWebTab.loading")}
        </div>
      )}
    </div>
  );
}
