import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { Api, Model } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { titleContext } from "./session-title";
import { broadcast, broadcastDesktop } from "./ipc-broadcast";

const dir = mkdtempSync(path.join(os.tmpdir(), "momentum-title-"));
const history = path.join(dir, "sessions", "project");
mkdirSync(history, { recursive: true });
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn(), broadcastDesktop: vi.fn() }));
vi.mock("./pi-session-dir", () => ({
  ensureSessionManagerClass: async () => SessionManager,
  getPiSessionDir: () => history, getPiSessionDirectoryPath: () => history,
}));

const model = { id: "chosen-model" } as Model<Api>;
const completeSimple = vi.fn(async () => fauxAssistantMessage("标题：“商品库存同步”"));
const backend = vi.fn(async () => ({ model, runtime: { completeSimple }, isCurrent: () => true }));
const user = (content: string) => ({ role: "user" as const, content, timestamp: Date.now() });
let service: typeof import("./session-service");
let manager: SessionManager;
beforeAll(async () => {
  vi.stubEnv("MOMENTUM_HOME", dir);
  service = await import("./session-service");
});
beforeEach(() => {
  vi.clearAllMocks();
  manager = SessionManager.create(dir, history);
  service.setLiveSessionLookup(() => null);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it("names a closed session from its edited branch and persists only a title entry", async () => {
  const omitted = manager.appendMessage(user("omitted"));
  manager.appendContextEdit(omitted, null);
  manager.appendMessage(user("修复商品列表"));
  manager.appendMessage(fauxAssistantMessage([fauxThinking("private"), fauxToolCall("hidden", {}), fauxText("已定位库存问题")]));
  manager.appendMessage({ role: "toolResult", toolName: "hidden", toolCallId: "call", isError: false,
    content: [fauxText("tool output")], timestamp: Date.now() });
  manager.appendMessage({ role: "user", content: [fauxText("同步库存"), { type: "image", data: "mockImage", mimeType: "image/png" }], timestamp: Date.now() });
  manager.appendSessionInfo("原标题");
  const id = manager.getSessionId();
  await expect(service.autoNameSession(id, dir, backend)).resolves.toEqual({ ok: true, title: "商品库存同步" });
  expect(completeSimple).toHaveBeenCalledWith(model, {
    systemPrompt: expect.any(String),
    messages: [{ role: "user", content: "user: 修复商品列表\nassistant: 已定位库存问题\nuser: 同步库存", timestamp: expect.any(Number) }],
  }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  const reopened = SessionManager.open(manager.getSessionFile()!, history, dir);
  expect(reopened.getSessionName()).toBe("商品库存同步");
  expect(reopened.getEntries().slice(manager.getEntries().length)).toEqual([expect.objectContaining({ type: "session_info" })]);
  expect(broadcast).toHaveBeenCalledWith("agent:session-renamed", { sessionId: id, title: "商品库存同步" });
});

it("keeps the opening and recent text even for a long conversation", () => {
  const text = titleContext([user("opening"), ...Array.from({ length: 80 }, () => user("long".repeat(900))), user("latest")]);
  expect(text.length).toBeLessThanOrEqual(6000);
  expect(text.startsWith("user: opening")).toBe(true);
  expect(text.endsWith("user: latest")).toBe(true);
});

function persistHeader() {
  const file = manager.getSessionFile()!;
  if (!existsSync(file)) {
    writeFileSync(file, [manager.getHeader(), ...manager.getEntries()].map(row => JSON.stringify(row)).join("\n") + "\n");
    manager = SessionManager.open(file, history, dir);
  }
}

function liveSession() {
  persistHeader();
  const setSessionName = vi.fn();
  service.setLiveSessionLookup(() => ({ sessionManager: manager, setSessionName }) as never);
  return setSessionName;
}

it("keeps a first-send fallback when the title model fails and never overwrites an existing title", async () => {
  const write = liveSession();
  const id = manager.getSessionId();
  const initial = { firstMessage: "整理商品库存并导出一份新的库存清单", signal: new AbortController().signal };
  manager.appendMessage(user(initial.firstMessage));
  completeSimple.mockRejectedValueOnce(new Error("offline"));
  await service.autoNameSession(id, dir, backend, initial);
  expect(write).toHaveBeenCalledExactlyOnceWith(initial.firstMessage);
  expect(vi.mocked(broadcastDesktop).mock.calls).toEqual([
    ["agent:session-naming", { sessionId: id, active: true }],
    ["agent:session-naming", { sessionId: id, active: false }],
  ]);
  manager.appendSessionInfo("保留此标题");
  await service.autoNameSession(id, dir, backend, initial);
  expect(completeSimple).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledOnce();
});

it("completes a legacy truncated fallback name with the whole first message", async () => {
  const write = liveSession();
  const id = manager.getSessionId();
  const firstMessage = "整理商品库存并导出一份新的库存清单";
  manager.appendMessage(user(firstMessage));
  manager.appendSessionInfo(firstMessage.slice(0, 15) + "…");
  const listed = await service.listSessions(dir, { includePreview: false });
  expect(listed.find((session) => session.sessionId === id)?.title).toBe(firstMessage);
  await vi.waitFor(() => expect(write).toHaveBeenCalledExactlyOnceWith(firstMessage));
  expect(broadcast).toHaveBeenCalledWith("agent:session-renamed", { sessionId: id, title: firstMessage });
});

it("does not write a fallback when the first turn is cancelled", async () => {
  const write = liveSession();
  const controller = new AbortController();
  manager.appendMessage(user("hello"));
  completeSimple.mockImplementationOnce(async () => {
    controller.abort();
    return fauxAssistantMessage("late");
  });
  const result = await service.autoNameSession(manager.getSessionId(), dir, backend,
    { firstMessage: "hello", signal: controller.signal });
  expect(result).toEqual({ ok: false, reason: "cancelled" });
  expect(write).not.toHaveBeenCalled();
});

it("preserves the title on empty input, missing model, partial or malformed output", async () => {
  const write = liveSession();
  const id = manager.getSessionId();
  expect(await service.autoNameSession(id, dir, backend)).toEqual({ ok: false, reason: "empty" });
  expect(backend).not.toHaveBeenCalled();
  manager.appendMessage(user("hello"));
  expect(await service.autoNameSession(id, dir, async () => ({ ...await backend(), model: null }))).toEqual({ ok: false, reason: "no-model" });
  completeSimple.mockResolvedValueOnce(fauxAssistantMessage("partial", { stopReason: "length" }))
    .mockResolvedValueOnce(fauxAssistantMessage("one\ntwo")).mockRejectedValueOnce(new Error("offline"));
  for (let i = 0; i < 3; i++) expect(await service.autoNameSession(id, dir, backend)).toEqual({ ok: false, reason: "failed" });
  expect(write).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();
});

it("deduplicates requests and lets a subsequent manual title win even if the model ignores abort", async () => {
  const write = liveSession();
  const id = manager.getSessionId();
  manager.appendMessage(user("live context"));
  let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
  completeSimple.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = service.autoNameSession(id, dir, backend);
  await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledOnce());
  expect(await service.autoNameSession(id, dir, backend)).toEqual({ ok: false, reason: "busy" });
  await service.renameSession(id, "手动标题", dir);
  finish(fauxAssistantMessage("late title"));
  expect(await pending).toEqual({ ok: false, reason: "cancelled" });
  expect(write).toHaveBeenCalledExactlyOnceWith("手动标题");
  expect(await service.autoNameSession(id, dir, backend)).toEqual({ ok: true, title: "商品库存同步" });
  expect(write).toHaveBeenLastCalledWith("商品库存同步");
});

it("does not recreate a deleted session or leave a fallback title after a delayed reply", async () => {
  const id = manager.getSessionId();
  manager.appendMessage(user("review the catalog"));
  manager.appendMessage(fauxAssistantMessage("reviewed"));
  let finish!: (reply: ReturnType<typeof fauxAssistantMessage>) => void;
  completeSimple.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = service.autoNameSession(id, dir, backend);
  await vi.waitFor(() => expect(completeSimple).toHaveBeenCalledOnce());
  await service.deleteSession(id, dir);
  finish(fauxAssistantMessage("late title"));
  expect(await pending).toEqual({ ok: false, reason: "cancelled" });
  expect(existsSync(manager.getSessionFile()!)).toBe(false);
  expect(await service.hasCustomTitle(id, dir)).toBe(false);
  expect(broadcast).not.toHaveBeenCalledWith("agent:session-renamed", expect.anything());
});
