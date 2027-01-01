import { useEffect } from "react";
import { hasUiPatchBlockers, useUiPatchRevision } from "./ui-patch-state";
import { useAskStore } from "../stores/ask-store";
import { useDelegationStore } from "../stores/delegation-store";
import { useTabStore, type Tab } from "../stores/tab-store";

const snapshotKey = "momentum.ui-patch.workspace";
const rollbackMs = 35_000;
const idleMs = 15_000;
const activity = ["keydown", "pointerdown", "wheel", "input", "compositionstart", "drop", "hashchange"] as const;
interface WorkspaceSnapshot {
  url: string;
  at: number;
  tabs: Tab[];
  activeTabId: string;
  restored?: boolean;
}

let expiry: number | undefined;
function discardSnapshot() {
  if (expiry === undefined) return;
  window.clearTimeout(expiry);
  expiry = undefined;
  try { sessionStorage.removeItem(snapshotKey); } catch { /* 读取时另校验有效期。 */ }
}

// 各窗口的 localStorage 可能互相覆盖，热刷新用窗口自己的快照。只存标签元数据。
function saveSnapshot(snapshot: WorkspaceSnapshot, timeout: number) {
  window.clearTimeout(expiry);
  sessionStorage.setItem(snapshotKey, JSON.stringify(snapshot));
  expiry = window.setTimeout(discardSnapshot, timeout);
}

/** 在首帧挂载前恢复，防止 fresh / session 等首次进入项目的参数覆盖当前标签。 */
export function restoreUiPatchWorkspace(): boolean {
  try {
    const json = sessionStorage.getItem(snapshotKey);
    if (!json) return false;
    sessionStorage.removeItem(snapshotKey);
    const saved: WorkspaceSnapshot = JSON.parse(json);
    const age = Date.now() - saved.at;
    const navigation = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type;
    // 渲染进程崩溃时，主进程只能重新加载原地址来回退。
    if (!window.electronAPI?.app?.support?.uiPatch || saved.url !== location.href ||
        !(navigation === "reload" || (saved.restored === true && navigation === "navigate")) ||
        !(age >= 0 && age < rollbackMs) || !Array.isArray(saved.tabs) ||
        !saved.tabs.every(t => t && typeof t.id === "string" && typeof t.title === "string" &&
          ["chat", "file", "squad"].includes(t.type) && !t.dirty) ||
        !saved.tabs.some(t => t.id === saved.activeTabId)) return false;
    // 第一轮可能因其他窗口启动失败而回退。第二轮或用户开始操作后不再复用。
    if (!saved.restored) saveSnapshot({ ...saved, restored: true }, rollbackMs - age);
    useTabStore.setState({ tabs: saved.tabs, activeTabId: saved.activeTabId });
    return true;
  } catch {
    return false;
  }
}

function prepareWorkspace() {
  const { tabs, activeTabId, runningSessions } = useTabStore.getState();
  const { agentTasks, shellTasks } = useDelegationStore.getState();
  const field = document.activeElement;
  // 聊天输入框会自动获得焦点。空闲判定、输入法与草稿保护仍然生效。
  const emptyComposer = field instanceof HTMLTextAreaElement && field.matches(".chat-input") && !field.value;
  if (hasUiPatchBlockers() || runningSessions.size || agentTasks.length || shellTasks.length ||
      Object.keys(useAskStore.getState().asks).length || tabs.some(tab => tab.dirty) ||
      document.querySelector('[role="dialog"],[role="alertdialog"],[aria-modal="true"],[aria-busy="true"],.modal-overlay,[data-context-menu]') ||
      (document.hasFocus() && !emptyComposer && field?.matches("textarea,input,[contenteditable=true]")) ||
      window.getSelection()?.isCollapsed === false) return false;
  if (/^#\/mlin(?:[/?]|$)/.test(location.hash)) return true;
  if (!tabs.length && !activeTabId) return !location.hash || /^#\/?(?:\?|$)/.test(location.hash);
  if (!activeTabId || !tabs.some(tab => tab.id === activeTabId)) return false;
  try {
    // 多窗口中任一窗口拒绝时，本窗口仍在运行，几秒后主动废弃本轮快照。
    saveSnapshot({ tabs, activeTabId, at: Date.now(), url: location.href }, 6_000);
    return true;
  } catch {
    return false;
  }
}

/** 仅随已挂载的页面握手，根级错误页、加载占位页不参与。 */
export function UiPatchBridge({ setupComplete }: { setupComplete: boolean }) {
  useEffect(() => {
    const api = window.electronAPI?.app?.support?.uiPatch;
    if (!api) return;
    let live = true;
    let lastInput = Date.now();
    const recordInput = () => {
      lastInput = Date.now();
      discardSnapshot();
    };
    for (const type of activity) window.addEventListener(type, recordInput, true);
    const unsubscribe = api.onPrepare(async () => {
      discardSnapshot();
      return live && setupComplete && Date.now() - lastInput >= idleMs && prepareWorkspace();
    });
    void Promise.resolve().then(async () => {
      if (!live) return;
      const revision = await api.ready();
      if (live) useUiPatchRevision.setState(Number.isSafeInteger(revision) && revision > 0 ? revision : 0);
    }).catch(error => console.warn("[ui-patch] 启动确认失败", error));
    return () => {
      live = false;
      unsubscribe();
      for (const type of activity) window.removeEventListener(type, recordInput, true);
    };
  }, [setupComplete]);
  return null;
}
