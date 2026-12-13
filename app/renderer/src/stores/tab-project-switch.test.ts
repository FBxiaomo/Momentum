import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTabStore } from "./tab-store";

describe("cross-project concurrent sessions in tab-store", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { location: { hash: "" } });
    useTabStore.setState({ tabs: [], activeTabId: null, runningSessions: new Set() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
