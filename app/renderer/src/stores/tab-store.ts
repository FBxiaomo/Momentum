import { uiText } from "../lib/i18n";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { useChatStore } from "./chat-store";

export interface Tab {
  id: string;
  type: "file" | "chat" | "squad";
  title: string;
  /** App-owned placeholder; real session names and file names never get a key. */
  titleKey?: "ui.App.newSession" | "ui.ProjectPage.newProject" | "ui.tab-store.conversation";
  filePath?: string;
  sessionId?: string;
  isNewProject?: boolean;
  dirty?: boolean;
  isDesigner?: boolean;
  /** 是否为 Mlin 内置助理会话标签页（独立于当前项目工作区，不随普通项目混淆）。 */
  isMlin?: boolean;
  /** 标签页归属项目 ID；跨项目后台保活运行中会话时用于隔离项目上下文。 */
  projectId?: string;
  /** 标签页专属工作区路径（如 Mlin 助理或跨项目保活会话的工作区）；未设置时沿用当前项目路径。 */
  projectPath?: string;
  /** markdown 文件的查看方式（预览/源码）；未设置 = 默认预览。按 tab 记忆，切走切回不重置 */
  mdView?: "preview" | "source";
}

interface TabState {
  tabs: Tab[];
  activeTabId: string | null;
  runningSessions: Set<string>;
  openTab: (tab: Tab) => void;
  closeTab: (id: string, suppressDefaultTab?: boolean) => void;
  setActiveTab: (id: string) => void;
  clearTabs: () => void;
  /** 切换项目时仅清理其他项目的空闲标签，保留运行中会话、Mlin 与目标项目已有标签。 */
  switchProjectTabs: (targetProjectId?: string) => void;
  setDirty: (id: string, dirty: boolean) => void;
  updateTab: (id: string, patch: Partial<Omit<Tab, "id">>) => void;
  setSessionRunning: (sessionId: string, running: boolean) => void;
  /** 是否有真实 tab(chat 已有 sessionId 或 file)——TabBar 显隐与新建会话可用性统一判断 */
  hasRealTabs: () => boolean;
  /** 关闭空会话 tab(chat 无 sessionId);不存在则无操作——切到真实会话时统一清理 */
  closeEmptyTab: (targetProjectId?: string) => void;
  /** 打开会话:关闭空 tab → 已有则激活,否则新建 tab。会话列表与 TabBar 联动入口 */
  openSession: (sessionId: string, title?: string, projectId?: string, projectPath?: string) => void;
}

// 只供自动清理查询，显式关页仍按原有流程处理。面板卸载时移除，不能写入标签备份。
const retentionChecks = new Map<string, () => boolean>();
export function registerTabRetention(id: string, check: () => boolean): () => void {
  retentionChecks.set(id, check);
  return () => { if (retentionChecks.get(id) === check) retentionChecks.delete(id); };
}

let nextTabIdx = 0;

function genId(): string {
  nextTabIdx += 1;
  return `tab-${Date.now()}-${nextTabIdx}`;
}

// 新窗口标记检测（同步执行，React 渲染前即可用）
function isFreshWindow(): boolean {
  if (typeof window === "undefined") return false;
  const hashQuery = window.location.hash.split("?")[1] || "";
  return new URLSearchParams(hashQuery).get("fresh") === "1";
}

export const useTabStore = create<TabState>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeTabId: null,
      runningSessions: new Set<string>(),

      openTab: (tab) => {
        const { tabs } = get();
        const existing = tabs.find(
          (t) =>
            (tab.type === "file" && t.type === "file" && t.filePath === tab.filePath) ||
            (tab.type === "squad" && t.type === "squad") ||
            (tab.isMlin && t.isMlin) ||
            // Only dedup by sessionId if it's a real SDK session (not undefined=new)
            (tab.type === "chat" && t.type === "chat" && tab.sessionId && t.sessionId === tab.sessionId)
        );
        // 重新打开会话 → 取消关闭 tab 时的延迟回收(会话继续用内存态)
        if (tab.type === "chat" && tab.sessionId) {
          window.electronAPI?.agent?.cancelReclaim?.(tab.sessionId).catch(() => {});
        }
        if (existing) {
          set({ activeTabId: existing.id });
          return;
        }
        // 打开 file tab 或 Mlin 助理 tab 会让标签栏显形，清理占位空会话 tab
        if (tab.type === "file" || tab.isMlin) get().closeEmptyTab();
        const newTab: Tab = { ...tab, id: tab.id || genId() };
        set((s) => ({ tabs: [...s.tabs, newTab], activeTabId: newTab.id }));
      },

      closeTab: (id, suppressDefaultTab = false) => {
        // Evict chat messages from memory when tab is closed
        const tab = get().tabs.find((t) => t.id === id);
        if (tab?.sessionId) {
          useChatStore.getState().evictSession(tab.sessionId);
          // 关闭标签后主进程延迟回收；运行中任务与其他查看者结束后再释放。
          if (tab.type === "chat") {
            window.electronAPI?.agent?.reclaimChat?.(tab.sessionId).catch(() => {});
          }
        }
        set((s) => {
          const idx = s.tabs.findIndex((t) => t.id === id);
          const nextTabs = s.tabs.filter((t) => t.id !== id);
          // 关闭所有 tab → 自动回到默认页面(补建空会话 tab,输入卡片居中);
          // suppressDefaultTab=true(如 closeEmptyTab 联动清理)时不补建
          if (nextTabs.length === 0 && !suppressDefaultTab) {
            const defaultTab: Tab = { id: genId(), type: "chat", title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" };
            return { tabs: [defaultTab], activeTabId: defaultTab.id };
          }
          let nextActiveId = s.activeTabId;
          if (s.activeTabId === id) {
            const sameProject = tab?.projectId ? nextTabs.filter((t) => t.projectId === tab.projectId) : nextTabs;
            if (sameProject.length > 0) {
              nextActiveId = sameProject[Math.min(idx, sameProject.length - 1)]?.id ?? sameProject[0]!.id;
            } else if (nextTabs.length === 0) {
              nextActiveId = null;
            } else {
              const nextIdx = Math.min(idx, nextTabs.length - 1);
              nextActiveId = nextTabs[nextIdx]?.id ?? null;
            }
          }
          return { tabs: nextTabs, activeTabId: nextActiveId };
        });
      },

      setActiveTab: (id) => set({ activeTabId: id }),

      clearTabs: () => set({ tabs: [], activeTabId: null }),

      switchProjectTabs: (targetProjectId) => {
        const { tabs, runningSessions } = get();
        const kept: Tab[] = [];
        for (const tab of tabs) {
          const isRunningChat = tab.type === "chat" && !!tab.sessionId && runningSessions.has(tab.sessionId);
          const belongsToTarget = !!targetProjectId && tab.projectId === targetProjectId;
          if (tab.isMlin || tab.type === "squad" || isRunningChat || belongsToTarget || tab.dirty || retentionChecks.get(tab.id)?.()) {
            kept.push(tab);
          } else if (tab.sessionId) {
            useChatStore.getState().evictSession(tab.sessionId);
          }
        }
        const targetTab = kept.find(t => t.id === get().activeTabId && t.projectId === targetProjectId && !t.isMlin)
          ?? kept.find((t) => !!targetProjectId && t.projectId === targetProjectId && !t.isMlin);
        set({
          tabs: kept,
          activeTabId: targetTab?.id ?? null,
        });
      },

      setDirty: (id, dirty) => set((s) => ({
        tabs: s.tabs.map((t) => (t.id === id ? { ...t, dirty } : t)),
      })),

      updateTab: (id, patch) => set((s) => ({
        tabs: s.tabs.map((t) => (t.id === id ? { ...t, ...(patch.title !== undefined ? { titleKey: undefined } : {}), ...patch } : t)),
      })),

      setSessionRunning: (sessionId, running) => set((s) => {
        if (s.runningSessions.has(sessionId) === running) return s;
        const next = new Set(s.runningSessions);
        if (running) next.add(sessionId);
        else next.delete(sessionId);
        return { runningSessions: next };
      }),

      hasRealTabs: () => get().tabs.some((t) => t.type !== "chat" || t.sessionId || t.isMlin),

      closeEmptyTab: (targetProjectId) => {
        const empty = get().tabs.find((t) =>
          t.type === "chat" && !t.sessionId && !t.isMlin && !retentionChecks.get(t.id)?.()
          && (!targetProjectId || !t.projectId || t.projectId === targetProjectId),
        );
        // suppressDefaultTab:联动清理(切真实会话)时关闭空 tab,不触发默认页补建
        if (empty) get().closeTab(empty.id, true);
      },

      openSession: (sessionId, title, projectId, projectPath) => {
        get().closeEmptyTab(projectId);
        // 已有同 session 的 tab → 激活并同步标题(会话列表点击带真实标题,覆盖"对话"占位)
        const existing = get().tabs.find((t) => t.type === "chat" && t.sessionId === sessionId);
        if (existing) {
          const patch: Partial<Omit<Tab, "id">> = {};
          if (title && (existing.title !== title || existing.titleKey)) patch.title = title;
          if (projectId && !existing.projectId) patch.projectId = projectId;
          if (projectPath && !existing.projectPath) patch.projectPath = projectPath;
          if (Object.keys(patch).length > 0) get().updateTab(existing.id, patch);
          set({ activeTabId: existing.id });
          return;
        }
        get().openTab({
          id: "",
          type: "chat",
          title: title || uiText("ui.tab-store.conversation"),
          titleKey: title ? undefined : "ui.tab-store.conversation",
          sessionId,
          projectId,
          projectPath,
        });
      },
    }),
    {
      name: "momentum-tabs",
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ tabs: state.tabs, activeTabId: state.activeTabId }),
      // 新窗口不恢复 localStorage 中的旧标签页（防止跨窗口泄漏）
      skipHydration: isFreshWindow(),
    }
  )
);

/** 本地存储先于订阅恢复，首次也要向主进程登记。仅本地为空时才加载窗口备份。 */
export async function restoreWorkspaceTabs(): Promise<void> {
  if (useTabStore.getState().tabs.length) {
    syncWorkspaceTabs(useTabStore.getState());
    return;
  }
  if (!isFreshWindow()) {
    try {
      const backup = await window.electronAPI?.tab?.restore?.();
      if (backup?.tabs?.length && !useTabStore.getState().tabs.length) {
        const tabs = backup.tabs as Tab[];
        const selected = tabs.find(t => t.id === backup.activeTabId) ?? tabs[0];
        // 一次提交，避免逐个激活后台标签，或用不完整的列表覆盖主进程备份。
        useTabStore.setState({ tabs, activeTabId: selected?.id ?? null });
      }
    } catch (error) { console.warn("[tabs] 恢复标签备份失败", error); }
  }
  if (!useTabStore.getState().tabs.length) {
    useTabStore.getState().openTab({ id: `new-${Date.now()}`, type: "chat", title: uiText("ui.App.newSession"), titleKey: "ui.App.newSession" });
  }
}

let synced = false;
function syncWorkspaceTabs(state: TabState): void {
  if (typeof window === "undefined" || /^#\/mlin(?:[/?]|$)/.test(window.location?.hash ?? "")) return;
  // 首次渲染空状态不同步（会覆盖主进程的旧备份），等 App 恢复或用户开 tab 后同步
  if (!synced && state.tabs.length === 0) return;
  synced = true;
  window.electronAPI?.tab?.save?.({
    tabs: state.tabs.map((t) => ({ id: t.id, type: t.type, title: t.title, titleKey: t.titleKey, filePath: t.filePath, sessionId: t.sessionId, isDesigner: t.isDesigner, isMlin: t.isMlin, projectId: t.projectId, projectPath: t.projectPath, mdView: t.mdView })),
    activeTabId: state.activeTabId,
  })?.catch(error => console.warn("[tabs] 同步标签备份失败", error));
}

useTabStore.subscribe((state, previous) => {
  if (state.tabs !== previous.tabs || state.activeTabId !== previous.activeTabId) syncWorkspaceTabs(state);
});
