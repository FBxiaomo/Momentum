import { afterEach, describe, expect, it, vi } from "vitest";
import { MlinCoordinationStore } from "../store";
import { MlinSettingsCoordinator, type SettingsHost, type Selection } from "../settings";
import { createMlinCoordinationToolset } from "../toolset";

const refs = { projectRef: "prj_0123456789ab", sessionRef: "ses_123456789abc" };
const stores: MlinCoordinationStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); });

function setup() {
  const store = new MlinCoordinationStore({ dbFile: ":memory:" });
  stores.push(store);
  const grant = store.createGrant({ capability: "sessions", principalKind: "desktop-tab",
    projectRef: refs.projectRef, includeTitles: false, includeArchived: false, maxMessages: 2, maxChars: 1000, ttlMinutes: 10 }, "desktop-window");
  const state = { current: { provider: "A", model: "same", thinkingLevel: "medium" },
    revision: "a", busy: false, turn: 1 };
  const target = { projectPath: "project", sessionId: "session", label: "项目甲 / 目标", valid: () => true };
  const confirm = vi.fn(async (_detail: string, _signal: AbortSignal) => true);
  const apply = vi.fn<SettingsHost["apply"]>(async (_target, next: Selection, guard) => { guard(); return next; });
  const settings = new MlinSettingsCoordinator(store, {
    resolve: async () => target, snapshot: () => ({ ...state }), confirm, apply,
    models: async () => ["A", "B"].map(provider => ({ provider, model: "same", levels: ["medium", "high"] })),
  });
  const options = async () => {
    const choices = await settings.options(refs, grant, "owner");
    return { ...refs, optionRef: choices.options![1]!.optionRef, thinkingLevel: "high" };
  };
  return { settings, state, store, grant, confirm, apply, options, target };
}

describe("Mlin 独立设置确认", () => {
  it("同名模型保留供应商，经单独确认后读回，禁止重复和跨主题使用", async () => {
    const f = setup();
    const input = await f.options();
    await expect(f.settings.propose(input, f.grant, "another")).rejects.toThrow();
    await expect(f.settings.propose({ ...input, thinkingLevel: "max" }, f.grant, "owner")).rejects.toThrow();
    await expect(f.settings.propose({ ...input, approve: true }, f.grant, "owner")).rejects.toThrow();
    const result = await f.settings.propose(input, f.grant, "owner");
    expect(f.confirm).toHaveBeenCalledTimes(2);
    expect(f.confirm.mock.calls[1]?.[0]).toMatch(/B \/ same.*high[\s\S]*费用/);
    expect(result).toMatchObject({ state: "applied", current: { provider: "B", thinkingLevel: "high" } });
    await expect(f.settings.propose(input, f.grant, "owner")).rejects.toThrow();
    expect(f.apply).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(f.store.listRecentAudit())).not.toContain("项目甲");
  });

  it("忙时不打断，仅下一回合消费一次", async () => {
    const f = setup();
    f.state.busy = true;
    const result = await f.settings.propose(await f.options(), f.grant, "owner");
    expect(result.state).toBe("pending");
    expect(f.apply).not.toHaveBeenCalled();
    f.state.busy = false;
    expect(await f.settings.beforeSend("other", "project")).toBeUndefined();
    expect(await f.settings.beforeSend("session", "project")).toMatchObject({ provider: "B", model: "same", thinkingLevel: "high" });
    expect(await f.settings.beforeSend("session", "project")).toBeUndefined();
    expect(f.apply).toHaveBeenCalledTimes(1);
  });

  it.each(["revoke", "change", "new-turn", "archive"] as const)("授权后发生 %s 不再应用", async reason => {
    const f = setup();
    f.state.busy = true;
    await f.settings.propose(await f.options(), f.grant, "owner");
    f.state.busy = false;
    if (reason === "revoke") f.store.revokeAll("desktop-window");
    if (reason === "change") f.state.revision = "newer";
    if (reason === "new-turn") f.state.turn++;
    if (reason === "archive") f.target.valid = () => false;
    await expect(f.settings.beforeSend("session", "project")).rejects.toThrow();
    expect(f.apply).not.toHaveBeenCalled();
  });

  it("审批期间撤权或读回不符时不能声称成功", async () => {
    const f = setup();
    const input = await f.options();
    f.confirm.mockImplementationOnce(async () => { f.store.revokeAll("desktop-window"); return true; });
    await expect(f.settings.propose(input, f.grant, "owner")).rejects.toThrow();
    expect(f.apply).not.toHaveBeenCalled();
    const g = setup();
    g.apply.mockResolvedValueOnce(g.state.current);
    await expect(g.settings.propose(await g.options(), g.grant, "owner")).rejects.toThrow();
    expect(g.store.listRecentAudit(1)[0]?.outcome).toBe("unavailable");
  });

  it("从 Pi 工具入口发起预览并拒绝改动，不泄露宿主信息", async () => {
    const f = setup();
    const tools = await createMlinCoordinationToolset({ store: f.store, settings: f.settings,
      getPrincipal: () => ({ kind: "desktop-tab" }) });
    const run = async (name: string, input: Record<string, unknown>) => {
      const tool = tools.find(t => t.name === name)!;
      const reply = await tool.execute("tool-" + name, input, new AbortController().signal, () => {}, undefined as never);
      const content = reply.content[0]!;
      if (content.type !== "text") throw Error("没有返回可读结果");
      return JSON.parse(content.text);
    };
    const catalog = await run("mlin_model_options", refs);
    expect(catalog.state).toBe("available");
    expect(JSON.stringify(catalog)).not.toContain("sessionId");
    f.confirm.mockResolvedValueOnce(false);
    const result = await run("mlin_propose_settings", { ...refs, optionRef: catalog.options[1].optionRef, thinkingLevel: "high" });
    expect(result.state).toBe("denied");
    expect(f.apply).not.toHaveBeenCalled();
  });

  it("同会话并发提议被阻断，未知或跨主体回执不可见，过期与未确认结果不自动重放", async () => {
    const f = setup();
    const firstChoices = await f.settings.options(refs, f.grant, "owner");
    let releaseConfirm!: (ok: boolean) => void;
    f.confirm.mockImplementationOnce(() => new Promise<boolean>(resolve => { releaseConfirm = resolve; }));
    const firstInput = { ...refs, optionRef: firstChoices.options![1]!.optionRef, thinkingLevel: "high" };
    const secondInput = { ...refs, optionRef: firstChoices.options![0]!.optionRef, thinkingLevel: "high" };
    const inFlight = f.settings.propose(firstInput, f.grant, "owner");
    // 审批窗口打开期间同会话再次提议必须被拒绝，防止并发双改。
    await expect(f.settings.propose(secondInput, f.grant, "owner")).rejects.toThrow("待处理的设置");
    releaseConfirm(false);
    expect((await inFlight).state).toBe("denied");

    // 未知与跨 owner 回执统一返回 unavailable，不暴露状态也不自动重放。
    expect(f.settings.status("unknown-operation-id", "owner")).toEqual({ state: "unavailable" });

    // 忙时排队后超过有效期，状态变为 expired 且下一轮发送前绝不应用。
    let now = Date.now();
    const expiring = new MlinSettingsCoordinator(f.store, {
      resolve: async () => f.target,
      snapshot: () => ({ ...f.state }),
      confirm: async () => true,
      apply: f.apply,
      models: async () => ["A", "B"].map(provider => ({ provider, model: "same", levels: ["medium", "high"] })),
    }, () => now);
    f.state.busy = true;
    const expChoices = await expiring.options(refs, f.grant, "owner");
    const queued = await expiring.propose({ ...refs, optionRef: expChoices.options![1]!.optionRef, thinkingLevel: "high" }, f.grant, "owner");
    expect(queued.state).toBe("pending");
    expect(expiring.status(queued.operation!, "other-owner")).toEqual({ state: "unavailable" });
    expect(expiring.status(queued.operation!, "owner")).toEqual({ state: "pending" });
    now += 301_000;
    expect(expiring.status(queued.operation!, "owner")).toEqual({ state: "expired" });
    f.state.busy = false;
    await expect(expiring.beforeSend("session", "project")).rejects.toThrow();
    expect(f.apply).not.toHaveBeenCalled();

    // 读回不一致导致 unconfirmed 后，记录保持 unconfirmed 且二次 beforeSend 不自动重放。
    const badApply = vi.fn<SettingsHost["apply"]>(async () => f.state.current);
    const failed = new MlinSettingsCoordinator(f.store, {
      resolve: async () => f.target,
      snapshot: () => ({ ...f.state }),
      confirm: async () => true,
      apply: badApply,
      models: async () => ["A", "B"].map(provider => ({ provider, model: "same", levels: ["medium", "high"] })),
    });
    f.state.busy = true;
    const failChoices = await failed.options(refs, f.grant, "owner");
    const failQueued = await failed.propose({ ...refs, optionRef: failChoices.options![1]!.optionRef, thinkingLevel: "high" }, f.grant, "owner");
    f.state.busy = false;
    await expect(failed.beforeSend("session", "project")).rejects.toThrow("未确认");
    expect(failed.status(failQueued.operation!, "owner")).toEqual({ state: "unconfirmed" });
    expect(await failed.beforeSend("session", "project")).toBeUndefined();
    expect(badApply).toHaveBeenCalledTimes(1);

    // 确认途中连接断线/取消信号中止，不执行 apply。
    const abortCtrl = new AbortController();
    const aborting = setup();
    const abortInput = await aborting.options();
    aborting.confirm.mockImplementationOnce(async (_detail, signal) => {
      abortCtrl.abort();
      return !signal.aborted;
    });
    const abortedRes = await aborting.settings.propose(abortInput, aborting.grant, "owner", abortCtrl.signal);
    expect(abortedRes.state).toBe("denied");
    expect(aborting.apply).not.toHaveBeenCalled();
  });
});
