import fs from "node:fs";
import { afterAll, expect, it, vi } from "vitest";
import { registerMemoryIpc } from "./memory/ipc";
import { readCache, writeCache } from "./session-cache";

const fixture = vi.hoisted(() => {
  const root = process.getBuiltinModule("node:fs").mkdtempSync(
    process.getBuiltinModule("node:path").join(process.getBuiltinModule("node:os").tmpdir(), "g04-memory-"));
  vi.stubEnv("MOMENTUM_HOME", root);
  return { root, calls: new Map<string, (event: unknown, data: unknown) => Promise<unknown>>() };
});
vi.mock("electron", () => ({ ipcMain: { handle: (key: string, fn: (event: unknown, payload: unknown) => Promise<unknown>) =>
  fixture.calls.set(key, fn) } }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
afterAll(() => { vi.unstubAllEnvs(); fs.rmSync(fixture.root, { recursive: true, force: true }); });

it("记忆会话入口不能允许无有效窗口的请求修改缓存", async () => {
  const frontActivity = vi.fn();
  const authorize = vi.fn(async () => ({ guard: vi.fn() }));
  registerMemoryIpc({ frontActivity } as unknown as Parameters<typeof registerMemoryIpc>[0], authorize);
  writeCache("fixture", { memoryMode: "off", permissionMode: "readonly" });
  const before = readCache("fixture");
  const result = await fixture.calls.get("memory:session-mode")!(
    { sender: { mainFrame: {} }, senderFrame: null }, { sessionId: "fixture", mode: "record" }).catch((error: unknown) => error);
  expect.soft(readCache("fixture")).toEqual(before);
  expect.soft(frontActivity).not.toHaveBeenCalled();
  expect(result).toBeInstanceOf(Error);
  expect(authorize).not.toHaveBeenCalled();
});

it.each(["off", "use", "record"] as const)("主框架复核归属后可读写 %s，项目失效后拒绝写入", async mode => {
  const frontActivity = vi.fn();
  const guard = vi.fn();
  const authorize = vi.fn(async () => ({ guard }));
  registerMemoryIpc({ frontActivity } as unknown as Parameters<typeof registerMemoryIpc>[0], authorize);
  const mainFrame = {};
  const event = { sender: { mainFrame }, senderFrame: mainFrame };
  const sessionId = "memory-" + mode;
  writeCache(sessionId, { permissionMode: "readonly" });
  const invoke = fixture.calls.get("memory:session-mode")!;
  await expect(invoke(event, { sessionId, mode })).resolves.toBe(mode);
  await expect(invoke(event, { sessionId })).resolves.toBe(mode);
  expect(authorize).toHaveBeenCalledWith(event, sessionId);
  expect(guard).toHaveBeenCalledTimes(2);
  guard.mockImplementationOnce(() => { throw Error("项目已移除"); });
  await expect(invoke(event, { sessionId, mode: mode === "off" ? "record" : "off" })).rejects.toThrow("项目已移除");
  expect(frontActivity).toHaveBeenCalledOnce();
  expect(readCache(sessionId)).toMatchObject({ memoryMode: mode, permissionMode: "readonly" });
});
