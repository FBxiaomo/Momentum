import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, ipcMain, type WebContents } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UiPatchRuntime } from "./ui-patch-runtime";
import { uiPatchSource } from "./ui-patch-source";
import { UiPatchStore } from "./ui-patch-store";
import { record } from "./diagnostic-log";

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

const baseVersion = "1.10.0-rc.2";
const keys = generateKeyPairSync("ed25519");
const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
let dir: string;
const entry = () => pathToFileURL(path.join(dir, "dist/index.html")).href;
const store = () => new UiPatchStore({ dir, builtinDir: path.join(dir, "dist"), baseVersion, channel: "rc", publicKey });
function feed(revision: number) {
  const body = "test-ui-" + revision;
  const sha256 = createHash("sha256").update(body).digest("hex");
  const payload = JSON.stringify({ schema: 1, baseVersion, channel: "rc", revision,
    files: [{ path: "index.html", size: body.length, sha256 }] });
  const signature = sign(null, Buffer.from(payload), keys.privateKey).toString("base64");
  return uiPatchSource(baseVersion, "github", async url => {
    if (url.endsWith("/rc/" + baseVersion + "/latest.json")) return Response.json({ payload, signature });
    if (url.endsWith("/blobs/" + sha256)) return new Response(body);
    throw Error("unexpected fixture URL");
  });
}
class Page extends EventEmitter {
  mainFrame = {};
  safe = true;
  getURL = () => entry() + "#/project/test";
  isDestroyed = () => false;
  isLoadingMainFrame = () => false;
  isCrashed = () => false;
  reloadIgnoringCache = vi.fn();
  send(channel: string, ticket: string) {
    expect(channel).toBe("app:ui-patch-prepare");
    ipcMain.emit("app:ui-patch-prepared", this.event(), ticket, this.safe);
  }
  event() { return { sender: this, senderFrame: this.mainFrame }; }
  paint() {
    this.emit("did-navigate");
    return handlers.get("app:ui-patch-ready")!(this.event());
  }
  constructor(runtime: UiPatchRuntime) {
    super();
    runtime.track(this as unknown as WebContents);
  }
}
function quit() {
  app.emit("before-quit");
  ipcMain.removeAllListeners();
  handlers.clear();
}
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(tmpdir(), "g05-rc2-"));
  vi.useFakeTimers();
});
afterEach(async () => {
  quit();
  vi.useRealTimers();
  vi.clearAllMocks();
  await fs.rm(dir, { recursive: true, force: true });
});
async function launch(local = store()) {
  const online = vi.fn(async () => feed(2));
  const runtime = new UiPatchRuntime(entry(), local, online, () => false);
  await runtime.start();
  return { runtime, first: new Page(runtime), online };
}
async function seed(revision: number, healthy: boolean) {
  const local = store();
  const remote = feed(revision);
  await local.stage((await remote.manifest())!, remote.blob);
  if (healthy) {
    await local.begin(revision);
    await local.commit(revision);
  }
}
async function active(revision: number) {
  await vi.advanceTimersByTimeAsync(1500);
  await vi.waitFor(() => expect(record).toHaveBeenCalledWith("patch.active", undefined, revision));
}

it.each([0, 1])("RC2 从修订 %i 到 2 需所有窗口同意并分别完成首屏，离线读回 2", async from => {
  if (from) await seed(from, true);
  const { runtime, first } = await launch();
  const second = new Page(runtime);
  if (from) {
    expect(first.paint()).toBe(1);
    expect(second.paint()).toBe(1);
    await active(1);
  }
  second.safe = false;
  await runtime.check();
  expect(first.reloadIgnoringCache).not.toHaveBeenCalled();
  expect(second.reloadIgnoringCache).not.toHaveBeenCalled();
  second.safe = true;
  await runtime.check(false);
  expect(first.reloadIgnoringCache).toHaveBeenCalledOnce();
  expect(second.reloadIgnoringCache).toHaveBeenCalledOnce();
  expect(first.paint()).toBe(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(record).not.toHaveBeenCalledWith("patch.active", undefined, 2);
  expect(second.paint()).toBe(2);
  await active(2);
  quit();
  const offline = await launch();
  expect(offline.first.paint()).toBe(2);
  await vi.advanceTimersByTimeAsync(1500);
  expect(offline.online).not.toHaveBeenCalled();
  expect((await store().restore())?.revision).toBe(2);
});

it("离线试运行退出后保留健康版，拒绝重试失败修订", async () => {
  await seed(1, true);
  await seed(2, false);
  const trial = await launch();
  expect(trial.first.paint()).toBe(2);
  quit();
  const restart = await launch();
  expect(restart.first.paint()).toBe(1);
  expect(restart.online).not.toHaveBeenCalled();
  await active(1);
  await restart.runtime.check();
  expect(restart.first.reloadIgnoringCache).not.toHaveBeenCalled();
  expect(await store().staged()).toBeNull();
});

it("首屏宽限期内加入的窗口也要完成整段健康观察", async () => {
  await seed(2, false);
  const local = store();
  const commit = vi.spyOn(local, "commit");
  const { runtime, first } = await launch(local);
  first.paint();
  await vi.advanceTimersByTimeAsync(1400);
  const late = new Page(runtime);
  late.paint();
  await vi.advanceTimersByTimeAsync(200);
  await local.staged();
  expect(commit).not.toHaveBeenCalled();
  ipcMain.emit("app:diagnostic-fault", late.event(), "boundary");
  await vi.waitFor(() => expect(late.reloadIgnoringCache).toHaveBeenCalledOnce());
  expect(late.paint()).toBe(0);
  expect(first.reloadIgnoringCache).not.toHaveBeenCalled();
  await runtime.check(false);
  expect(first.reloadIgnoringCache).toHaveBeenCalledOnce();
  expect(first.paint()).toBe(0);
  expect(await store().restore()).toBeNull();
});

it("提交复验中新增窗口未就绪时，不得宣告成功或忽略其首屏失败", async () => {
  await seed(2, false);
  const local = store();
  const commit = local.commit.bind(local);
  const { runtime, first } = await launch(local);
  let late: Page;
  vi.spyOn(local, "commit").mockImplementationOnce(async (...args) => {
    const pending = commit(...args);
    queueMicrotask(() => { late = new Page(runtime); });
    return pending;
  });
  first.paint();
  await vi.advanceTimersByTimeAsync(1500);
  // 同一个 store 的请求按序执行，等待本轮提交结束。
  await local.staged();
  expect(record).not.toHaveBeenCalledWith("patch.active", undefined, 2);
  late!.emit("did-fail-load", {}, -2, "failed", entry(), true);
  await vi.waitFor(() => expect(late.reloadIgnoringCache).toHaveBeenCalledOnce());
  expect(late!.paint()).toBe(0);
  expect(await store().restore()).toBeNull();
});

it("复验已排队时退出，不能把未确认的修订写成健康版", async () => {
  await seed(1, true);
  await seed(2, false);
  const local = store();
  const original = local.commit.bind(local);
  const { first } = await launch(local);
  const commit = vi.spyOn(local, "commit").mockImplementationOnce((...args) => {
    const saved = original(...args);
    queueMicrotask(quit);
    return saved;
  });
  expect(first.paint()).toBe(2);
  await vi.advanceTimersByTimeAsync(1500);
  expect(commit).toHaveBeenCalledOnce();
  await local.staged();
  expect((await store().restore())?.revision).toBe(1);
});

it("复验中加入的窗口确认后能继续提交，重启不回退", async () => {
  await seed(2, false);
  const local = store();
  const original = local.commit.bind(local);
  const { runtime, first } = await launch(local);
  vi.spyOn(local, "commit").mockImplementationOnce((...args) => {
    const saved = original(...args);
    queueMicrotask(() => new Page(runtime).paint());
    return saved;
  });
  first.paint();
  await vi.advanceTimersByTimeAsync(1500);
  await local.staged();
  expect(record).not.toHaveBeenCalledWith("patch.active", undefined, 2);
  await active(2);
  quit();
  expect((await store().restore())?.revision).toBe(2);
});
