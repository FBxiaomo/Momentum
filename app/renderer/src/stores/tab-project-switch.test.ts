import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerTabRetention, restoreWorkspaceTabs, useTabStore } from "./tab-store";

describe("cross-project concurrent sessions in tab-store", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { hash: "" } });
    useTabStore.setState({ tabs: [], activeTabId: null, runningSessions: new Set() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("一次恢复备份并登记当前项，本地已有标签时也登记且不被备份覆盖", async () => {
    const tabs = ["background", "current"].map(id => ({ id, type: "chat", title: id, sessionId: id }));
    const restore = vi.fn(async () => ({ tabs, activeTabId: "current" }));
    const save = vi.fn(async () => {});
    vi.stubGlobal("window", { location: { hash: "" }, electronAPI: { tab: { restore, save } } });
    await restoreWorkspaceTabs();
    expect(save).toHaveBeenCalledExactlyOnceWith({ tabs, activeTabId: "current" });
    expect(useTabStore.getState().activeTabId).toBe("current");
    useTabStore.getState().setActiveTab("background");
    save.mockClear();
    await restoreWorkspaceTabs();
    expect(restore).toHaveBeenCalledOnce();
    expect(save).toHaveBeenCalledExactlyOnceWith({ tabs, activeTabId: "background" });
  });

  it("切换项目和自动清空占位页时保留未完成输入，取消登记后可正常清理", () => {
    const store = useTabStore.getState();
    store.openTab({ id: "empty", type: "chat", title: "新会话", projectId: "a" });
    const unregister = registerTabRetention("empty", () => true);
    try {
      store.closeEmptyTab("a");
      store.switchProjectTabs("b");
      expect(useTabStore.getState().tabs.map(tab => tab.id)).toEqual(["empty"]);
    } finally { unregister(); }
    store.closeEmptyTab("a");
    expect(useTabStore.getState().tabs).toHaveLength(0);
  });

  it("恢复同一工作区保留原选中项，不会额外激活第一个后台会话", () => {
    const store = useTabStore.getState();
    store.openSession("old", "old", "project");
    store.openSession("current", "current", "project");
    const selected = useTabStore.getState().activeTabId;
    store.switchProjectTabs("project");
    expect(useTabStore.getState().activeTabId).toBe(selected);
    expect(useTabStore.getState().tabs).toHaveLength(2);
  });

  it("keeps running chat tabs from other projects mounted while pruning idle tabs", () => {
    const store = useTabStore.getState();
    store.openSession("sess-a-run", "A Running", "proj-a", "/proj/a");
    store.openSession("sess-a-idle", "A Idle", "proj-a", "/proj/a");
    store.setSessionRunning("sess-a-run", true);

    useTabStore.getState().switchProjectTabs("proj-b");

    const afterB = useTabStore.getState();
    expect(afterB.tabs.map((t) => t.sessionId)).toEqual(["sess-a-run"]);
    expect(afterB.tabs[0]).toMatchObject({ projectId: "proj-a", projectPath: "/proj/a" });
    expect(afterB.runningSessions.has("sess-a-run")).toBe(true);
    expect(afterB.activeTabId).toBeNull();

    // 在项目 B 启动另一条会话并发执行
    afterB.openSession("sess-b-run", "B Running", "proj-b", "/proj/b");
    afterB.setSessionRunning("sess-b-run", true);

    // 切回项目 A：项目 B 的运行中会话继续保活，同时直接复用到项目 A 原有运行中标签
    useTabStore.getState().switchProjectTabs("proj-a");
    const afterBackToA = useTabStore.getState();
    expect(afterBackToA.tabs.map((t) => t.sessionId)).toEqual(["sess-a-run", "sess-b-run"]);
    expect(afterBackToA.runningSessions.has("sess-a-run")).toBe(true);
    expect(afterBackToA.runningSessions.has("sess-b-run")).toBe(true);
    const activeTab = afterBackToA.tabs.find((t) => t.id === afterBackToA.activeTabId);
    expect(activeTab?.sessionId).toBe("sess-a-run");
  });
});
