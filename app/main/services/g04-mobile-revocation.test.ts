import { expect, it, vi } from "vitest";
import { RemoteCommandRouter } from "./remote-command-router";
import type { AgentService } from "./agent-service";
import type { SessionCoordinator } from "./session-coordinator";
import type { Store } from "./store";
import type { RemoteCommandEnvelope } from "../../shared/remote-protocol";

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./agent-service", () => ({ getPendingAskSnapshots: () => [], respondAsk: vi.fn() }));
const cache = vi.hoisted(() => ({ write: vi.fn() }));
vi.mock("./session-cache", () => ({ readCache: () => ({ permissionMode: "standard" }), writeClientCache: cache.write }));
vi.mock("./session-service", () => ({ togglePin: vi.fn(), getSessionInfo: async () => ({ sessionId: "a" }) }));
vi.mock("./ipc-broadcast", () => ({ broadcast: vi.fn() }));
import { togglePin } from "./session-service";

const request = (command: "session.abort" | "session.pin" | "session.send" | "session.setPermission"): RemoteCommandEnvelope => ({
  version: 1, connectionId: "old", sequence: 1, sentAt: 1, kind: "command", requestId: "r",
  projectId: "A", sessionId: "a", payload: { command, data: { text: "fixture", pinned: true, mode: "full" } },
});

for (const device of ["app-A", "web-B"]) {
  it("切档等待清理时移除项目，不写权限 · " + device, async () => {
    const live = {};
    let listed = true;
    cache.write.mockClear();
    const check = () => { if (!listed) throw Object.assign(Error("gone"), { code: "PROJECT_NOT_FOUND" }); };
    const router = new RemoteCommandRouter({
      requireSession: async () => {
        check();
        return { project: { path: "fixture-A" }, session: { sessionId: "a" }, check };
      },
    } as unknown as SessionCoordinator, {
      getChatStatus: () => "idle", sandboxSessionIdentity: () => live,
      stopSandboxPrewarm: async () => { listed = false; }, refreshPermissionTools: vi.fn(),
      schedulePermissionToolRebuild: vi.fn(), refreshPermissionMcp: vi.fn(),
    } as unknown as AgentService, {} as Store);
    const result = await router.handle(device, request("session.setPermission"), () => true)
      .catch((error: unknown) => error);
    expect.soft(cache.write).not.toHaveBeenCalled();
    expect(result).toMatchObject({ code: "PROJECT_NOT_FOUND" });
  });
  it("发送等待期间撤销设备，发起回合前复核 · " + device, async () => {
    let valid = true;
    const launch = vi.fn();
    const router = new RemoteCommandRouter({
      requireSession: async () => ({ project: { path: "fixture-A" }, session: { sessionId: "a" }, check: vi.fn() }),
    } as unknown as SessionCoordinator, {
      sendMessage: async (...args: Parameters<AgentService["sendMessage"]>) => {
        await Promise.resolve();
        valid = false;
        const guard = args[17];
        guard?.();
        launch();
        return { sessionId: "a", chatId: "chat" };
      },
    } as unknown as AgentService, {} as Store);
    const result = await router.handle(device, request("session.send"), () => valid).catch((error: unknown) => error);
    expect.soft(launch).not.toHaveBeenCalled();
    expect(result).toMatchObject({ code: "DEVICE_REVOKED" });
  });
  it.each(["session.abort", "session.pin"] as const)("%s 在归属等待期间换绑后拒绝旧连接 · " + device, async command => {
    let binding = "old";
    const abort = vi.fn();
    vi.mocked(togglePin).mockClear();
    const router = new RemoteCommandRouter({
      requireSession: async () => {
        binding = "new";
        return { project: { path: "fixture-A" }, session: { sessionId: "a" } };
      },
    } as unknown as SessionCoordinator, { abort } as unknown as AgentService, {} as Store);
    const result = await router.handle(device, request(command), () => binding === "old")
      .catch((error: unknown) => error);
    expect.soft(abort).not.toHaveBeenCalled();
    expect.soft(togglePin).not.toHaveBeenCalled();
    expect(result).toMatchObject({ code: "DEVICE_REVOKED" });
  });
}
