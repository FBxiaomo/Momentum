import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { uiI18n } from "../lib/i18n";

const storage = new Map<string, string>();
const save = vi.fn();
vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) });
vi.stubGlobal("window", { location: { hash: "" }, electronAPI: { platform: "darwin", tab: { save }, agent: {} } });
vi.mock("./chat-store", () => ({ useChatStore: { getState: () => ({ evictSession: vi.fn() }) } }));
// SSR otherwise reads Zustand's initial snapshot; exercise the actual store state.
vi.mock("./tab-store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tab-store")>();
  return { ...actual, useTabStore: Object.assign(
    (selector: (state: ReturnType<typeof actual.useTabStore.getState>) => unknown) => selector(actual.useTabStore.getState()),
    actual.useTabStore,
  ) };
});
const { useTabStore } = await import("./tab-store");
const { sessionListActions } = await import("./session-list-actions");
const { TabBar } = await import("../components/TabBar");

afterEach(async () => {
  useTabStore.setState({ tabs: [], activeTabId: null });
  storage.clear();
  save.mockClear();
  await uiI18n.changeLanguage("zh-CN");
});

describe("localized tab placeholders", () => {
  it("keeps Squad independent from a project session also named Squad", () => {
    const header = () => renderToStaticMarkup(createElement(TabBar, { projectName: "Studio" }));
    const store = useTabStore.getState();
    store.openTab({ id: "project", type: "chat", title: "Squad", sessionId: "other" });
    store.openTab({ id: "team", type: "squad", title: "Squad" });
    expect(header()).toContain(">Squad</span>");
    expect(header()).not.toContain("Studio");
    store.setActiveTab("project");
    expect(header()).toContain(">Studio</span>");
  });

  it("shows Mlin independently and restores the project prefix for a chat with the same name", () => {
    const header = () => renderToStaticMarkup(createElement(TabBar, { projectName: "默认" }));
    const store = useTabStore.getState();
    store.openTab({ id: "chat", type: "chat", title: "Mlin", sessionId: "regular" });
    store.openTab({ id: "assistant", type: "chat", title: "Mlin", isMlin: true });
    expect(header()).toContain(">Mlin</span>");
    expect(header()).not.toContain("tabbar-project-name");

    store.updateTab("assistant", { sessionId: "primary", title: "小麦" });
    const assistant = header();
    expect(assistant).toContain(">小麦</span>");
    expect(assistant).not.toContain("默认");
    expect(assistant).not.toContain("tabbar-title-sep");

    store.setActiveTab("chat");
    const chat = header();
    expect(chat).toContain(">默认</span>");
    expect(chat).toContain("tabbar-title-sep");
    expect(chat).toContain(">Mlin</span>");
  });

  it("updates the active header title without translating identically named user sessions or files", async () => {
    useTabStore.getState().openTab({ id: "default", type: "chat", title: "新会话", titleKey: "ui.App.newSession", sessionId: "default-session" });
    useTabStore.getState().openSession("user-session", "新会话");
    const userSessionTabId = useTabStore.getState().tabs.find((tab) => tab.sessionId === "user-session")!.id;
    useTabStore.getState().openTab({ id: "file", type: "file", title: "中文.ts", filePath: "/中文.ts" });
    for (const locale of ["en", "zh-CN", "en"]) {
      await uiI18n.changeLanguage(locale);
      useTabStore.getState().setActiveTab("default");
      const defaultHtml = renderToStaticMarkup(createElement(TabBar, { projectName: "Momentum" }));
      expect(defaultHtml).toContain(">Momentum</span>");
      expect(defaultHtml).toContain(locale === "en" ? ">New session</span>" : ">新会话</span>");

      useTabStore.getState().setActiveTab(userSessionTabId);
      expect(renderToStaticMarkup(createElement(TabBar))).toContain(">新会话</span>");

      useTabStore.getState().setActiveTab("file");
      expect(renderToStaticMarkup(createElement(TabBar))).toContain(">中文.ts</span>");
    }
  });

  it("clears placeholder ownership even when the real title equals the old display string", async () => {
    useTabStore.getState().openTab({ id: "tab", type: "chat", title: "新会话", titleKey: "ui.App.newSession", sessionId: "session" });
    sessionListActions.applyTitle("session", "新会话");
    expect(useTabStore.getState().tabs[0]?.titleKey).toBeUndefined();
    await uiI18n.changeLanguage("en");
    expect(renderToStaticMarkup(createElement(TabBar))).not.toContain(">New session</span>");
    useTabStore.getState().updateTab("tab", { titleKey: "ui.App.newSession" });
    useTabStore.getState().openSession("session", "新会话");
    expect(useTabStore.getState().tabs[0]?.titleKey).toBeUndefined();
  });

  it("persists and backs up placeholder identity, retaining it on non-title updates", () => {
    useTabStore.getState().openSession("session");
    const tab = useTabStore.getState().tabs[0]!;
    useTabStore.getState().updateTab(tab.id, { dirty: true });
    expect(useTabStore.getState().tabs[0]?.titleKey).toBe("ui.tab-store.conversation");
    const persisted = JSON.parse(storage.get("momentum-tabs")!);
    expect(persisted.state.tabs[0].titleKey).toBe("ui.tab-store.conversation");
    expect(save.mock.lastCall?.[0].tabs[0].titleKey).toBe("ui.tab-store.conversation");
    useTabStore.getState().closeTab(tab.id);
    expect(useTabStore.getState().tabs[0]?.titleKey).toBe("ui.App.newSession");
  });
});
