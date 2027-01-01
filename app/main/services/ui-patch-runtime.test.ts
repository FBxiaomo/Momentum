import { EventEmitter } from "node:events";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, ipcMain, protocol, type WebContents } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UiPatchRuntime } from "./ui-patch-runtime";
import type { UiPatchBundle, UiPatchStore } from "./ui-patch-store";

const handlers = vi.hoisted(() => new Map<string, (event: unknown) => number>());
vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events");
  return {
    app: new EventEmitter(),
    ipcMain: Object.assign(new EventEmitter(), { handle: handlers.set.bind(handlers) }),
    protocol: { handle: vi.fn(), unhandle: vi.fn() },
  };
});
vi.mock("./auto-updater", () => ({}));
vi.mock("./diagnostic-log", () => ({ record: vi.fn() }));

const entry = pathToFileURL(path.resolve("renderer/dist/index.html")).href;
const previous: UiPatchBundle = { revision: 3, dir: "old", files: [] };
const candidate: UiPatchBundle = { revision: 4, dir: "new", files: [] };

class Page extends EventEmitter {
  readonly mainFrame = {};
  url = entry + "#/project/chat";
  getURL = () => this.url;
  isDestroyed = () => false;
  isLoadingMainFrame = () => false;
  isCrashed = vi.fn(() => false);
  send = vi.fn<(channel: string, ticket: string) => void>();
  reloadIgnoringCache = vi.fn();
  loadURL = vi.fn(async (_url: string) => undefined);
  event(frame = this.mainFrame) { return { sender: this, senderFrame: frame }; }
  prepared(ticket: string, safe: boolean, frame = this.mainFrame) {
    ipcMain.emit("app:ui-patch-prepared", this.event(frame), ticket, safe);
  }
  ready(frame = this.mainFrame) { return handlers.get("app:ui-patch-ready")!(this.event(frame)); }
}

async function launch(active: UiPatchBundle | null = null, staged: UiPatchBundle | null = null) {
  const store = {
    restore: vi.fn<UiPatchStore["restore"]>().mockResolvedValue(active),
    staged: vi.fn<UiPatchStore["staged"]>().mockResolvedValue(staged),
    stage: vi.fn<UiPatchStore["stage"]>().mockResolvedValue(candidate),
    begin: vi.fn<UiPatchStore["begin"]>().mockResolvedValue(undefined),
    cancel: vi.fn<UiPatchStore["cancel"]>().mockResolvedValue(undefined),
    commit: vi.fn<UiPatchStore["commit"]>().mockResolvedValue(undefined),
    reject: vi.fn<UiPatchStore["reject"]>().mockResolvedValue(undefined),
  };
  const source = vi.fn(async () => ({
    manifest: async () => "manifest", blob: async () => new Uint8Array(),
  }));
  const busy = vi.fn(() => false);
  const runtime = new UiPatchRuntime(entry, store as unknown as UiPatchStore, source, busy);
  await runtime.start();
  const page = new Page();
  runtime.track(page as unknown as WebContents);
  return { runtime, page, store, source, busy };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  app.emit("before-quit");
  handlers.clear();
  app.removeAllListeners();
  ipcMain.removeAllListeners();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("UI patch handoff", () => {
  it("ignores stale tickets, subframes, untracked windows and pages outside the packaged entry", async () => {
    const { runtime, page, store } = await launch();
    const checking = runtime.check();
    await vi.advanceTimersByTimeAsync(0);
    expect(page.send).toHaveBeenCalledWith("app:ui-patch-prepare", expect.any(String));
    const ticket = page.send.mock.calls[0]![1];
    page.prepared("stale-" + ticket, true);
    page.prepared(ticket, true, {});
    new Page().prepared(ticket, true);
    page.url = entry + "?other";
    page.prepared(ticket, true);
    page.url = entry;
    await vi.advanceTimersByTimeAsync(0);
    expect(store.begin).not.toHaveBeenCalled();
    page.prepared(ticket, false);
    await checking;
    expect(store.begin).not.toHaveBeenCalled();
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
    page.send.mockImplementationOnce((_channel, next) => {
      expect(next).not.toBe(ticket);
      page.prepared(ticket, false);
      page.prepared(next, true);
    });
    await runtime.check(false);
    expect(page.reloadIgnoringCache).toHaveBeenCalledOnce();
  });

  it.each(["input", "mobile"] as const)("cancels after begin when %s interrupts preparation, then reuses the candidate", async reason => {
    const { runtime, page, store, busy, source } = await launch();
    page.send.mockImplementation((_channel, ticket) => page.prepared(ticket, true));
    store.begin.mockImplementationOnce(async () => {
      if (reason === "input") page.emit("before-input-event");
      else busy.mockReturnValue(true);
    });
    await runtime.check();
    expect(store.cancel).toHaveBeenCalledWith(candidate.revision);
    expect(store.reject).not.toHaveBeenCalled();
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
    expect(protocol.handle).not.toHaveBeenCalled();
    busy.mockReturnValue(false);
    await runtime.check(false);
    expect(source).toHaveBeenCalledOnce();
    expect(store.stage).toHaveBeenCalledOnce();
    expect(store.begin).toHaveBeenCalledTimes(2);
    expect(page.reloadIgnoringCache).toHaveBeenCalledOnce();
  });

  it("abandons an outstanding preparation when quitting and ignores late receipts", async () => {
    const { runtime, page, store } = await launch();
    const checking = runtime.check();
    await vi.advanceTimersByTimeAsync(0);
    app.emit("before-quit");
    page.prepared(page.send.mock.calls[0]![1], true);
    await checking;
    expect(store.begin).not.toHaveBeenCalled();
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
  });
});

describe("UI patch cold start", () => {
  it("requires a fresh idle confirmation on an interactive window when another window times out", async () => {
    const { runtime, page, store } = await launch(null, candidate);
    const failed = new Page();
    runtime.track(failed as unknown as WebContents);
    page.emit("did-navigate");
    page.ready();
    page.emit("before-input-event");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(store.reject).toHaveBeenCalledWith(candidate.revision);
    expect(failed.reloadIgnoringCache).toHaveBeenCalledOnce();
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
    page.send.mockImplementationOnce((_channel, ticket) => page.prepared(ticket, false));
    await runtime.check(false);
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
    page.send.mockImplementationOnce((_channel, ticket) => page.prepared(ticket, true));
    await runtime.check(false);
    expect(page.reloadIgnoringCache).toHaveBeenCalledOnce();
    page.emit("did-navigate");
    expect(page.ready()).toBe(0);
  });

  it("tries the offline candidate and promotes it only after trusted navigation and a healthy first paint", async () => {
    const { page, store, source } = await launch(previous, candidate);
    expect(store.restore).toHaveBeenCalledBefore(store.staged);
    expect(store.staged).toHaveBeenCalledBefore(store.begin);
    expect(store.begin).toHaveBeenCalledWith(candidate.revision);
    expect(page.ready()).toBe(candidate.revision);
    page.emit("did-navigate");
    expect(page.ready({})).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.commit).not.toHaveBeenCalled();
    expect(page.ready()).toBe(candidate.revision);
    await vi.advanceTimersByTimeAsync(1_499);
    expect(store.commit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(store.commit).toHaveBeenCalledWith(candidate.revision);
    page.ready();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.commit).toHaveBeenCalledOnce();
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
    expect(source).not.toHaveBeenCalled();
  });

  it("rolls back once on a trusted boundary during the grace period and keeps the previous release", async () => {
    const { page, store } = await launch(previous, candidate);
    page.emit("did-navigate");
    page.ready();
    ipcMain.emit("app:diagnostic-fault", page.event({}), "boundary");
    ipcMain.emit("app:diagnostic-fault", page.event(), "error");
    expect(store.reject).not.toHaveBeenCalled();
    ipcMain.emit("app:diagnostic-fault", page.event(), "boundary");
    ipcMain.emit("app:diagnostic-fault", page.event(), "boundary");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.reject).toHaveBeenCalledOnce();
    expect(store.reject).toHaveBeenCalledWith(candidate.revision);
    expect(page.reloadIgnoringCache).toHaveBeenCalledOnce();
    page.emit("did-navigate");
    expect(page.ready()).toBe(previous.revision);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.commit).not.toHaveBeenCalled();
    expect(protocol.unhandle).not.toHaveBeenCalled();
  });

  it("recovers a crashed page at its previous route using the built-in renderer", async () => {
    const { page, store } = await launch(null, candidate);
    page.emit("did-fail-load", {}, -3, "aborted", entry, true);
    page.emit("did-fail-load", {}, -2, "subframe", entry, false);
    expect(store.reject).not.toHaveBeenCalled();
    page.isCrashed.mockReturnValue(true);
    page.emit("render-process-gone");
    await vi.advanceTimersByTimeAsync(0);
    expect(store.reject).toHaveBeenCalledWith(candidate.revision);
    expect(protocol.unhandle).toHaveBeenCalledWith("file");
    expect(page.loadURL).toHaveBeenCalledWith(entry + "#/project/chat");
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled();
    expect(page.ready()).toBe(0);
  });
});
