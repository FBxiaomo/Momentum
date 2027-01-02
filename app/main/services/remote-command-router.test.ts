import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { RemoteCommandRouter } from "./remote-command-router";
import * as sessionCache from "./session-cache";
import * as transitions from "./session-permission-transition";
import { backgroundShellRegistry, type BackgroundShell } from "./background-shell/registry";
import { createDelegation, resetRegistry } from "./task/registry";
import type { AgentService } from "./agent-service";
import type { SessionCoordinator } from "./session-coordinator";
import type { Store } from "./store";
import type { RemoteCommandEnvelope, RemoteCommandName, RemoteProject } from "../../shared/remote-protocol";
import { isSessionOpenElsewhere, removeMobileConnection } from "./session-visibility";

/**
 * 远程停止命令（shell.stop / delegation.stop）的归属校验。
 *
 * 停止是破坏性操作：远端只递交 ID，能不能停由 PC 判定——必须拒绝「不属于该会话」的目标，
 * 否则手机端可以凭任意 ID 停掉别的会话（甚至别的项目）正在跑的后台命令与委派。
 */

vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }));
// 只用到 agent-service 的两个模块级函数；避免在测试里加载整个 agent-service（pi SDK / 会话栈）
vi.mock("./agent-service", () => ({
  getPendingAskSnapshots: () => [],
  respondAsk: vi.fn(() => null),
}));

afterEach(() => {
  vi.restoreAllMocks();
  resetRegistry();
});

function envelope(command: RemoteCommandName, data: Record<string, unknown>, sessionId = "session-1"): RemoteCommandEnvelope {
  return {
    version: 1,
    connectionId: "connection-1",
    sequence: 1,
    sentAt: Date.now(),
    kind: "command",
    requestId: "request-1",
    projectId: "project-1",
    sessionId,
    payload: { command, data },
  };
}

function asPaired(router: RemoteCommandRouter, command: RemoteCommandEnvelope) {
  return router.handle("device-1", command, () => true);
}

function createRouter() {
  const requireSession = vi.fn(async () => ({
    check: vi.fn(),
    project: { path: "/tmp/project" },
    session: { sessionId: "session-1" },
  }));
  const stopDelegationTask = vi.fn(async () => {});
  const router = new RemoteCommandRouter(
    { requireSession } as unknown as SessionCoordinator,
    { stopDelegationTask } as unknown as AgentService,
    {} as unknown as Store,
  );
  return { router, requireSession, stopDelegationTask };
}

describe("RemoteCommandRouter · authorized mobile model menu", () => {
  const getSettings = () => ({
    model: "qa", chatThinkingLevel: "medium",
    apiProviders: { current: "active", configs: {
      active: { id: "active", name: "Active", presetId: "custom", model: "qa",
        models: ["qa"], extraModels: [{ id: "qa", name: "QA Alias" }] },
      hidden: { id: "hidden", name: "Other", apiKey: "synthetic-private-key", baseUrl: "synthetic-endpoint",
        model: "private-model", models: ["private-model", "shared", "shared"] },
      empty: { id: "empty", name: "Empty", models: [] as string[] },
    } },
  });
  const setup = () => {
    const settings = getSettings();
    const getChatStatus = vi.fn(() => "idle");
    const getModelThinkingSupport = vi.fn(async () => ["low", "high"]);
    const activateSession = vi.fn(async (): Promise<string | null> => "chat-1");
    const setModel = vi.fn(async () => {});
    const sendMessage = vi.fn(async () => ({ sessionId: "session-1", chatId: "chat" }));
    const requireSession = vi.fn(async () => ({ check: vi.fn(), project: { path: "/tmp/project" }, session: { archivedAt: 0 } }));
    const router = new RemoteCommandRouter(
      { requireProject: () => ({ path: "/tmp/project" }), requireSession } as unknown as SessionCoordinator,
      { getModelThinkingSupport, activateSession, setModel, sendMessage, getChatStatus } as unknown as AgentService,
      { getSettings: () => settings } as unknown as Store,
    );
    return { router, getModelThinkingSupport, activateSession, setModel, sendMessage, settings, getChatStatus, requireSession };
  };
  it("exposes only the active provider, real aliases and provider-specific thinking levels", async () => {
    const { router, getModelThinkingSupport } = setup();
    const catalog = await asPaired(router, envelope("capability.models", {}));
    expect(catalog).toMatchObject({ currentProvider: "active", providers: [{
      id: "active", models: [{ id: "qa", name: "QA Alias", thinkingLevels: ["low", "high"] }],
    }] });
    expect(JSON.stringify(catalog)).not.toContain("private-model");
    expect(getModelThinkingSupport).toHaveBeenCalledWith("qa", "active");
  });
  it("rejects an explicit stale or unauthorized provider without activating the session", async () => {
    const { router, activateSession, setModel } = setup();
    await expect(asPaired(router, envelope("session.setModel", { model: "qa", provider: "hidden" })))
      .rejects.toMatchObject({ code: "UNSUPPORTED_MODEL" });
    expect(activateSession).not.toHaveBeenCalled();
    expect(setModel).not.toHaveBeenCalled();
  });
  const configured = () => envelope("capability.models", { scope: "configured" });
  const switchToOther = () => envelope("session.setModel", { model: "private-model", provider: "hidden" });
  it("returns a strictly projected list for an authorized App only, skipping empty providers and duplicate IDs", async () => {
    const { router, getModelThinkingSupport } = setup();
    const app = await router.handle("phone", configured(), () => true);
    expect(app).toMatchObject({ features: { sessionProviders: true, autoReview: true }, currentProvider: "active",
      providers: [{ id: "active" }, { id: "hidden", name: "Other", currentModel: "private-model",
        models: [{ id: "private-model" }, { id: "shared" }] }] });
    expect(getModelThinkingSupport).toHaveBeenCalledWith("shared", "hidden");
    expect(JSON.stringify(app)).not.toMatch(/synthetic-|apiKey|baseUrl|empty/);
    for (const other of [await router.handle("web-desktop", configured(), () => true),
      await router.handle("phone", envelope("capability.models", {}), () => true)]) {
      expect(JSON.stringify(other)).not.toContain("private-model");
    }
    await expect(router.handle("web-desktop", switchToOther(), () => true)).rejects.toMatchObject({ code: "UNSUPPORTED_MODEL" });
    await expect(router.handle("phone", switchToOther(), () => false)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
  });
  it("accepts identical model IDs on different providers and leaves desktop defaults intact", async () => {
    const { router, settings, setModel, requireSession } = setup();
    settings.apiProviders.configs.active.models.push("shared");
    const before = JSON.stringify(settings);
    const choice = { model: "shared", provider: "hidden" };
    await expect(router.handle("phone", envelope("session.setModel", choice), () => true)).resolves.toEqual({ ok: true, ...choice });
    expect(requireSession).toHaveBeenCalledWith("project-1", "session-1", false);
    expect(setModel).toHaveBeenCalledWith("session-1", "shared", "hidden", expect.any(Function));
    expect(JSON.stringify(settings)).toBe(before);
  });
  it.each([{ model: "qa", provider: "empty" }, { model: "unknown" }, { model: "private-model", provider: "active" },
    { model: "qa", provider: "missing" }, { model: "qa", provider: null }])("rejects mismatched model or provider %j", async pair => {
    const { router, setModel, sendMessage } = setup();
    await expect(router.handle("phone", envelope("session.setModel", pair), () => true)).rejects.toMatchObject({ code: "UNSUPPORTED_MODEL" });
    const draft = envelope("session.send", { ...pair, text: "hello" });
    delete draft.sessionId;
    await expect(router.handle("phone", draft, () => true)).rejects.toMatchObject({ code: "UNSUPPORTED_MODEL" });
    expect(setModel).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
  it("checks device and model availability again after async work, before applying or disclosing", async () => {
    const { router, getModelThinkingSupport, activateSession, setModel, settings, getChatStatus } = setup();
    let allowed = false;
    const live = () => allowed;
    await expect(router.handle("phone", switchToOther(), live)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
    allowed = true;
    getModelThinkingSupport.mockImplementationOnce(async () => { allowed = false; return []; });
    await expect(router.handle("phone", configured(), live)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
    allowed = true;
    activateSession.mockImplementationOnce(async () => { allowed = false; return "chat-1"; });
    await expect(router.handle("phone", switchToOther(), live)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
    allowed = true;
    getChatStatus.mockReturnValueOnce("running");
    await expect(router.handle("phone", switchToOther(), live)).rejects.toThrow("回复结束");
    activateSession.mockImplementationOnce(async () => { settings.apiProviders.configs.hidden.models = []; return "chat-1"; });
    await expect(router.handle("phone", switchToOther(), live)).rejects.toMatchObject({ code: "UNSUPPORTED_MODEL" });
    expect(setModel).not.toHaveBeenCalled();
  });
  it("requires explicit restoration before a paired phone can mutate an archived conversation", async () => {
    const { router, requireSession, sendMessage, setModel, activateSession } = setup();
    requireSession.mockResolvedValue({ check: vi.fn(), project: { path: "/tmp/project" }, session: { archivedAt: 100 } });
    for (const request of [switchToOther(), envelope("session.send", { text: "hello" }),
      envelope("session.steer", { text: "hello" }), envelope("session.setPermission", { mode: "full" }),
      envelope("session.setThinking", { level: "high" }), envelope("session.file.read", { id: "file", offset: 0 })]) {
      await expect(asPaired(router, request)).rejects.toMatchObject({ code: "SESSION_ARCHIVED" });
    }
    expect(sendMessage).not.toHaveBeenCalled();
    expect(setModel).not.toHaveBeenCalled();
    expect(activateSession).not.toHaveBeenCalled();
  });
  it("never acknowledges a missing session or sends a provider SDK exception to the phone", async () => {
    const { router, activateSession, setModel } = setup();
    activateSession.mockResolvedValueOnce(null);
    await expect(router.handle("phone", switchToOther(), () => true)).rejects.toMatchObject({ code: "MODEL_UNAVAILABLE" });
    expect(setModel).not.toHaveBeenCalled();
    setModel.mockRejectedValueOnce(new Error("synthetic-private-field"));
    const error = await router.handle("phone", switchToOther(), () => true).catch((e: Error) => e);
    expect(error).toMatchObject({ code: "MODEL_UNAVAILABLE" });
    expect(String(error)).not.toContain("synthetic-private-field");
  });
  it("authorizes a pair on a new draft, never switches an existing session via send", async () => {
    const { router, sendMessage } = setup();
    const command = envelope("session.send", { text: "hello", model: "private-model", provider: "hidden", permissionMode: "auto-review" });
    await expect(router.handle("phone", command, () => true)).rejects.toMatchObject({ code: "UNSUPPORTED_MODEL" });
    delete command.sessionId;
    await router.handle("phone", command, () => true);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith("/tmp/project", "hello", null, "auto-review", "mobile",
      { model: "private-model", provider: "hidden" }, undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, false, undefined, expect.any(Function));
  });
  it("preserves the provider and real thinking choice for a new draft send", async () => {
    const { router, sendMessage } = setup();
    const command = envelope("session.send", { text: "hello", model: "qa", provider: "active", thinkingLevel: "high" });
    delete command.sessionId;
    await asPaired(router, command);
    expect(sendMessage).toHaveBeenCalledWith("/tmp/project", "hello", null, "standard", "mobile",
      { model: "qa", provider: "active" }, undefined, "high", undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, false, undefined, expect.any(Function));
  });
});

describe("RemoteCommandRouter · chat permissions", () => {
  function setup(saved?: string) {
    const cache = saved ? { permissionMode: saved, contextUsage: null, updatedAt: 1 } : null;
    vi.spyOn(sessionCache, "readCache").mockReturnValue(cache);
    const transition = vi.spyOn(transitions, "applySessionPermissionTransition").mockResolvedValue(undefined);
    const sendMessage = vi.fn(async (..._args: unknown[]) => ({ sessionId: "session-1", chatId: "chat" }));
    const project = { path: "/tmp/project" };
    const router = new RemoteCommandRouter(
      { requireProject: () => project, requireSession: async () => ({ project, check: vi.fn() }), getSessionSnapshot: async () => ({ cache: null }) } as unknown as SessionCoordinator,
      { sendMessage, getChatStatus: () => "idle" } as unknown as AgentService,
      { getSettings: () => ({ chatPermissionMode: saved }) } as unknown as Store,
    );
    return { router, transition, sendMessage };
  }

  it.each(["standard", "auto-review", "full", "readonly"])("passes %s unchanged to the session transition and send paths", async mode => {
    const { router, transition, sendMessage } = setup(mode);
    await router.handle("device-1", envelope("session.setPermission", { mode }), () => true);
    expect(transition).toHaveBeenCalledExactlyOnceWith("session-1", { permissionMode: mode }, expect.anything(), expect.any(Function));
    await router.handle("device-1", envelope("session.send", { text: "test", permissionMode: mode }), () => true);
    expect(sendMessage.mock.calls[0]?.[3]).toBe(mode);
  });

  it.each(["readonly", "sandbox", "restricted"])("does not silently replace legacy %s on sends", async saved => {
    const { router, sendMessage } = setup(saved);
    await router.handle("device-1", envelope("session.send", { text: "test", permissionMode: "standard" }), () => true);
    const draft = envelope("session.send", { text: "test" });
    delete draft.sessionId;
    await router.handle("device-1", draft, () => true);
    expect(sendMessage.mock.calls.map(args => args[3])).toEqual(["readonly", "readonly"]);
  });

  it("respects a read-only default for sessions with no override and accepts an explicit new draft choice", async () => {
    const { router, sendMessage } = setup("readonly");
    vi.mocked(sessionCache.readCache).mockReturnValue(null);
    await expect(router.handle("device-1", envelope("session.snapshot", {}), () => true)).resolves.toMatchObject({ cache: { permissionMode: "readonly" } });
    const command = envelope("session.send", { text: "test", permissionMode: "standard" });
    await router.handle("device-1", command, () => true);
    delete command.sessionId;
    await router.handle("device-1", command, () => true);
    expect(sendMessage.mock.calls.map(args => args[3])).toEqual(["readonly", "standard"]);
  });

  it("requires an explicit transition for elevated permissions and a live authorization", async () => {
    const { router, transition, sendMessage } = setup();
    const elevate = envelope("session.setPermission", { mode: "full" });
    await expect(router.handle("device-1", elevate, () => false)).rejects.toMatchObject({ code: "DEVICE_REVOKED" });
    expect(transition).not.toHaveBeenCalled();
    await asPaired(router, envelope("session.send", { text: "continue", permissionMode: "full" }));
    expect(sendMessage.mock.calls[0]?.[3]).toBe("standard");
  });

  it("rejects unknown values without sending or transitioning", async () => {
    const { router, transition, sendMessage } = setup();
    await expect(router.handle("device-1", envelope("session.setPermission", { mode: "auto" }), () => true)).rejects.toThrow();
    await expect(router.handle("device-1", envelope("session.send", { text: "test", permissionMode: "auto" }), () => true)).rejects.toThrow();
    expect(transition).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

it("returns bounded system resource diagnostics without project or session data", async () => {
  const { router } = createRouter();
  const result = await asPaired(router, envelope("diagnostic.sample", {})) as { cpuPercent: number | null; memoryPercent: number };
  expect(Object.keys(result).sort()).toEqual(["cpuPercent", "memoryPercent"]);
  if (result.cpuPercent !== null) {
    expect(result.cpuPercent).toBeGreaterThanOrEqual(0);
    expect(result.cpuPercent).toBeLessThanOrEqual(100);
  }
  expect(result.memoryPercent).toBeGreaterThanOrEqual(0);
  expect(result.memoryPercent).toBeLessThanOrEqual(100);
});

function stubShells(shells: Array<{ id: string; sessionId?: string; logPath?: string }>): void {
  vi.spyOn(backgroundShellRegistry, "list")
    .mockReturnValue(shells.map((shell) => shell as unknown as BackgroundShell));
}

describe("RemoteCommandRouter · shell.stop", () => {
  it("停止本会话的后台命令：走 registry.stop 且来源记为用户", async () => {
    stubShells([{ id: "shell-1", sessionId: "session-1" }]);
    const stop = vi.spyOn(backgroundShellRegistry, "stop").mockReturnValue(true);
    const { router } = createRouter();

    await expect(asPaired(router, envelope("shell.stop", { shellId: "shell-1" })))
      .resolves.toEqual({ ok: true });
    expect(stop).toHaveBeenCalledWith("shell-1", "user");
  });

  it("拒绝其他会话的后台命令，且不触发停止", async () => {
    stubShells([{ id: "shell-1", sessionId: "session-2" }]);
    const stop = vi.spyOn(backgroundShellRegistry, "stop").mockReturnValue(true);
    const { router } = createRouter();

    await expect(asPaired(router, envelope("shell.stop", { shellId: "shell-1" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
    expect(stop).not.toHaveBeenCalled();
  });

  it("拒绝无会话归属（sessionId 缺失）与不存在的后台命令", async () => {
    stubShells([{ id: "shell-1" }]);
    vi.spyOn(backgroundShellRegistry, "stop").mockReturnValue(true);
    const { router } = createRouter();

    await expect(asPaired(router, envelope("shell.stop", { shellId: "shell-1" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
    await expect(asPaired(router, envelope("shell.stop", { shellId: "shell-404" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
  });
});

describe("RemoteCommandRouter · shell.readLog", () => {
  it("按 shellId 读本会话命令的日志尾部，不回传本机路径", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "em-shell-log-"));
    const logPath = path.join(dir, "shell.log");
    fs.writeFileSync(logPath, "line-1\nline-2\n");
    stubShells([{ id: "shell-1", sessionId: "session-1", logPath }]);
    const { router } = createRouter();

    const result = await asPaired(router, envelope("shell.readLog", { shellId: "shell-1" }));
    expect(result).toEqual({ content: "line-1\nline-2\n", truncated: false });
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("拒绝其他会话的后台命令与不存在的命令（归属校验与 shell.stop 同一条）", async () => {
    stubShells([{ id: "shell-1", sessionId: "session-2", logPath: "/tmp/whatever.log" }]);
    const { router } = createRouter();

    await expect(asPaired(router, envelope("shell.readLog", { shellId: "shell-1" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
    await expect(asPaired(router, envelope("shell.readLog", { shellId: "shell-404" })))
      .rejects.toMatchObject({ code: "SHELL_NOT_FOUND" });
  });
});

describe("RemoteCommandRouter · delegation.stop", () => {
  it("停止本会话的委派任务：复用主进程 stopDelegationTask", async () => {
    const record = createDelegation("session-1", [{ task: "做事" }], "session-1");
    const { router, stopDelegationTask } = createRouter();

    await expect(asPaired(router, envelope("delegation.stop", {
      delegationId: record.delegationId,
      taskIndex: 0,
    }))).resolves.toEqual({ ok: true });
    expect(stopDelegationTask).toHaveBeenCalledWith(record.delegationId, 0);
  });

  it("拒绝其他会话的委派，且不触发停止", async () => {
    const record = createDelegation("session-2", [{ task: "做事" }], "session-2");
    const { router, stopDelegationTask } = createRouter();

    await expect(asPaired(router, envelope("delegation.stop", {
      delegationId: record.delegationId,
      taskIndex: 0,
    }))).rejects.toMatchObject({ code: "DELEGATION_NOT_FOUND" });
    expect(stopDelegationTask).not.toHaveBeenCalled();
  });

  it("拒绝越界任务序号与非法委派 ID", async () => {
    const record = createDelegation("session-1", [{ task: "做事" }], "session-1");
    const { router, stopDelegationTask } = createRouter();

    await expect(asPaired(router, envelope("delegation.stop", {
      delegationId: record.delegationId,
      taskIndex: 3,
    }))).rejects.toMatchObject({ code: "DELEGATION_NOT_FOUND" });
    await expect(asPaired(router, envelope("delegation.stop", {
      delegationId: "not-a-uuid",
      taskIndex: 0,
    }))).rejects.toThrow();
    expect(stopDelegationTask).not.toHaveBeenCalled();
  });
});

describe("RemoteCommandRouter · 独立浏览项目", () => {
  const routerWith = (
    coordinator: Partial<SessionCoordinator>,
  ) => new RemoteCommandRouter(
    coordinator as unknown as SessionCoordinator,
    {} as unknown as AgentService,
    {} as unknown as Store,
  );

  it("advertises project browsing before clients use the new commands", async () => {
    const router = new RemoteCommandRouter(
      {} as SessionCoordinator, {} as AgentService,
      { getSettings: () => ({}) } as unknown as Store,
    );
    await expect(asPaired(router, envelope("capability.models", {})))
      .resolves.toMatchObject({ features: { projectBrowse: true, sessionView: true, backgroundProjects: true } });
  });

  it("keeps mobile presence independent from message subscriptions and supports leaving", async () => {
    const router = routerWith({ requireSession: vi.fn(async () => ({ check: vi.fn(), session: { sessionId: "view-session" } })) as never });
    const command = envelope("session.view", { viewerId: "viewer-1" });
    command.sessionId = "view-session";
    await expect(asPaired(router, command)).resolves.toEqual({ ok: true });
    expect(isSessionOpenElsewhere("view-session")).toBe(true);
    const leave = envelope("session.view", { viewerId: "viewer-1" });
    delete leave.sessionId;
    leave.sequence = command.sequence + 1;
    await asPaired(router, leave);
    expect(isSessionOpenElsewhere("view-session")).toBe(false);
    removeMobileConnection("device-1", command.connectionId);
  });

  it("project.list 返回全部项目（含未打开的标记）", async () => {
    const projects: RemoteProject[] = [{ id: "p1", name: "P1", status: "development", open: false }];
    const listProjects = vi.fn(() => projects);
    const router = routerWith({ listProjects });
    await expect(asPaired(router, envelope("project.list", {}))).resolves.toEqual(projects);
    expect(listProjects).toHaveBeenCalledOnce();
  });

  it("accepts legacy project.open as a permission check only", async () => {
    const requireProject = vi.fn() as never;
    const router = routerWith({ requireProject });
    await expect(asPaired(router, envelope("project.open", {})))
      .resolves.toEqual({ ok: true, projectId: "project-1" });
    expect(requireProject).toHaveBeenCalledExactlyOnceWith("project-1");
    const missing = envelope("project.open", {});
    delete missing.projectId;
    await expect(asPaired(router, missing)).rejects.toThrow();
  });

  it.each(["project.open", "session.create", "session.send"] as const)("rejects inaccessible project on %s", async name => {
    const router = routerWith({ requireProject: () => { throw new Error("unavailable"); } });
    const cmd = envelope(name, { text: "hello" });
    delete cmd.sessionId;
    await expect(asPaired(router, cmd)).rejects.toThrow("unavailable");
  });
});
