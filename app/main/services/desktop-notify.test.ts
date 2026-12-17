import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationSound, NotificationTurnMode } from "../../shared/notifications";
import { dispatchDesktopNotification } from "./desktop-notify";
import type { Store } from "./store";

const mocks = vi.hoisted(() => ({
  shown: [] as Array<{ title: string; body: string; silent?: boolean }>,
  focused: null as unknown,
  supported: true,
}));

vi.mock("electron", async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  class FakeNotification extends Emitter {
    static isSupported(): boolean { return mocks.supported; }
    constructor(private readonly options: { title: string; body?: string; silent?: boolean }) { super(); }
    show(): void { mocks.shown.push({ title: this.options.title, body: this.options.body ?? "", silent: this.options.silent }); }
  }
  return {
    Notification: FakeNotification,
    BrowserWindow: {
      getFocusedWindow: () => mocks.focused,
      getAllWindows: () => [],
      fromWebContents: () => null,
    },
    ipcMain: { handle: () => {} },
  };
});

function storeWith(settings: {
  notificationTurnComplete?: NotificationTurnMode;
  notificationPermission?: boolean;
  notificationQuestion?: boolean;
  notificationSound?: NotificationSound;
}): Store {
  return {
    getSettings: () => ({
      notificationTurnComplete: settings.notificationTurnComplete ?? "unfocused",
      notificationPermission: settings.notificationPermission ?? true,
      notificationQuestion: settings.notificationQuestion ?? true,
      notificationSound: settings.notificationSound ?? "default",
    }),
  } as unknown as Store;
}

const turn = (key: string) => ({ key, kind: "turn" as const, title: "回复已完成", body: "已完成" });

beforeEach(() => {
  mocks.shown.length = 0;
  mocks.focused = null;
  mocks.supported = true;
});

describe("dispatchDesktopNotification", () => {
  it("notifies and returns the configured sound once the app is unfocused", () => {
    const result = dispatchDesktopNotification(storeWith({ notificationTurnComplete: "unfocused", notificationSound: "crisp" }), turn("turn-unfocused"), null);
    expect(result).toEqual({ notified: true, sound: "crisp" });
    expect(mocks.shown).toEqual([{ title: "回复已完成", body: "已完成", silent: true }]);
  });

  it("notifies even when focused in always mode and returns none when the sound is off", () => {
    mocks.focused = { id: 1 };
    const result = dispatchDesktopNotification(storeWith({ notificationTurnComplete: "always", notificationSound: "none" }), turn("turn-always"), null);
    expect(result).toEqual({ notified: true, sound: "none" });
  });

  // 轮次完成这一项连提示音一起管：关闭或窗口在前台 → 既不弹小窗也不出声
  it("skips both the toast and the sound when the turn notification is off", () => {
    const result = dispatchDesktopNotification(storeWith({ notificationTurnComplete: "off", notificationSound: "default" }), turn("turn-off"), null);
    expect(result).toEqual({ notified: false, sound: "none" });
    expect(mocks.shown).toHaveLength(0);
  });

  it("skips both the toast and the sound while a window is focused in unfocused mode", () => {
    mocks.focused = { id: 1 };
    const result = dispatchDesktopNotification(storeWith({ notificationTurnComplete: "unfocused", notificationSound: "soft" }), turn("turn-focused"), null);
    expect(result).toEqual({ notified: false, sound: "none" });
    expect(mocks.shown).toHaveLength(0);
  });

  it("deduplicates the same key across windows (only the first one gets sound and toast)", () => {
    const store = storeWith({ notificationTurnComplete: "always" });
    expect(dispatchDesktopNotification(store, turn("turn-dup"), null)).toEqual({ notified: true, sound: "default" });
    expect(dispatchDesktopNotification(store, turn("turn-dup"), null)).toEqual({ notified: false, sound: "none" });
    expect(mocks.shown).toHaveLength(1);
  });

  it("keeps the sound when the OS cannot show notifications", () => {
    mocks.supported = false;
    const result = dispatchDesktopNotification(storeWith({ notificationTurnComplete: "always" }), turn("turn-unsupported"), null);
    expect(result).toEqual({ notified: false, sound: "default" });
  });

  // 权限/提问开关只管小窗；提示音仍由「通知提示音」自己决定（「无」即不响）
  it("permission and question switches gate only their toast, sound stays with the sound setting", () => {
    const off = storeWith({ notificationPermission: false, notificationQuestion: false });
    expect(dispatchDesktopNotification(off, { key: "perm-off", kind: "permission", title: "需要你确认" }, null)).toEqual({ notified: false, sound: "default" });
    expect(dispatchDesktopNotification(off, { key: "ask-off", kind: "question", title: "提问" }, null)).toEqual({ notified: false, sound: "default" });
    const offSilent = storeWith({ notificationPermission: false, notificationQuestion: false, notificationSound: "none" });
    expect(dispatchDesktopNotification(offSilent, { key: "perm-silent", kind: "permission", title: "需要你确认" }, null)).toEqual({ notified: false, sound: "none" });
    const on = storeWith({});
    expect(dispatchDesktopNotification(on, { key: "perm-on", kind: "permission", title: "需要你确认" }, null)).toEqual({ notified: true, sound: "default" });
    expect(dispatchDesktopNotification(on, { key: "ask-on", kind: "question", title: "提问" }, null)).toEqual({ notified: true, sound: "default" });
  });
});
