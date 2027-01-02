import { mkdirSync, writeFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));

const fixture = vi.hoisted(() => ({ name: "原标题" }));
vi.mock("./pi-session", () => ({
  listPiSessions: async () => [{
    id: "session-1", path: file, name: fixture.name,
    created: new Date(0), modified: new Date(0), messageCount: 0,
    firstMessage: "", allMessagesText: "",
  }],
  getPiSessionDir: () => "/tmp",
  tryGetPiSessionDir: () => "/tmp",
}));

vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));

const home = mkdtempSync(path.join(os.tmpdir(), "em-rename-fallback-"));
vi.stubEnv("MOMENTUM_HOME", home);
vi.stubEnv("PI_CODING_AGENT_DIR", home);
let file: string;
const sessionManager = { getSessionId: () => "session-1", getCwd: () => home, getSessionFile: () => file };
let service: typeof import("./session-service");
beforeAll(async () => {
  service = await import("./session-service");
  const { ensureSessionManagerClass } = await import("./pi-session-dir");
  const Manager = await ensureSessionManagerClass();
  const dir = Manager.create(home).getSessionDir();
  mkdirSync(dir, { recursive: true });
  file = path.join(dir, "session-1.jsonl");
  writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "session-1", cwd: home, timestamp: new Date().toISOString() }) + "\n");
});
afterAll(() => { vi.unstubAllEnvs(); rmSync(home, { recursive: true, force: true }); });

describe("活会话改名回退", () => {
  it("原生写入失败时回退标题在重开列表后可见，下一次成功则清除回退", async () => {
    service.setLiveSessionLookup(() => ({ sessionManager, setSessionName: () => { throw new Error("disk write failed"); } }) as never);
    await service.renameSession("session-1", "回退标题", home);
    expect((await service.listSessions(home))[0]?.title).toBe("回退标题");

    service.setLiveSessionLookup(() => ({ sessionManager, setSessionName: (name: string) => { fixture.name = name; } }) as never);
    await service.renameSession("session-1", "原生标题", home);
    expect((await service.listSessions(home))[0]?.title).toBe("原生标题");
    expect(JSON.parse(readFileSync(path.join(home, "session-titles.json"), "utf-8"))).toEqual({});
  });
});
