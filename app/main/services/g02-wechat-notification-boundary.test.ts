import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentService } from "./agent-service";
import type { MlinSchedule, MlinScheduleInput, MlinStatus } from "../../shared/mlin";
import { MlinService } from "./mlin-service";
import { WechatChannelService } from "./wechat-channel-service";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() }, shell: { openPath: vi.fn() } }));
vi.mock("./mlin-runtime-ipc", () => ({ isPrivateMlinCaller: () => false, isPrivateMlinHost: () => false }));
import { publicMlinStatus } from "./mlin-controller";

const root = path.join(__dirname, "../../../../temp/rc110-wechat-notice-evidence/g02-final");
const COMPLETED = "【Mlin 定时提醒】\n定时任务已完成。\n这是固定状态通知，不包含任务名称、指令、运行结果或回复内容。";
const FAILED = "【Mlin 定时提醒】\n定时任务未能完成。\n这是固定状态通知，不包含任务名称、指令、失败原因或运行输出。";
const ACCOUNT_A = "G02_ACCOUNT_A_PRIVATE";
const ACCOUNT_B = "G02_ACCOUNT_B_PRIVATE";
const ALICE = "G02_ALICE_PRIVATE";
const BOB = "G02_BOB_PRIVATE";
const CAROL = "G02_CAROL_PRIVATE";
const TOKEN_A_ALICE = "G02_TOKEN_A_ALICE_PRIVATE";
const TOKEN_A_BOB = "G02_TOKEN_A_BOB_PRIVATE";
const TOKEN_B_CAROL = "G02_TOKEN_B_CAROL_PRIVATE";
const SECRET = "G02_UNIQUE_SECRET_7e34c9";

type Outbound = { account: string; peer: string; token?: string; text: string };
let home = "";
let previousHome: string | undefined;
let outbound: Outbound[] = [];
let sendMode: "ok" | "stale" | "reject" | "ratelimit" = "ok";

beforeEach(() => {
  fs.mkdirSync(root, { recursive: true });
  home = fs.mkdtempSync(path.join(root, "home-"));
  previousHome = process.env.MOMENTUM_HOME;
  process.env.MOMENTUM_HOME = home;
  outbound = [];
  sendMode = "ok";
  vi.stubGlobal("fetch", vi.fn((input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("getupdates")) {
      return new Promise<never>((_resolve, reject) => {
        const signal = init?.signal;
        const abort = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
        if (signal?.aborted) abort();
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
    if (url.includes("sendmessage")) {
      const body = JSON.parse(String(init?.body)) as { msg: { to_user_id: string; context_token?: string; item_list: Array<{ text_item?: { text?: string } }> } };
      outbound.push({
        account: "simulated-active-account",
        peer: body.msg.to_user_id,
        token: body.msg.context_token,
        text: body.msg.item_list[0]?.text_item?.text ?? "",
      });
      if (sendMode === "stale") return Promise.resolve(new Response(JSON.stringify({ ret: -2, errmsg: "prepare failed" })));
      if (sendMode === "ratelimit") return Promise.resolve(new Response(JSON.stringify({ ret: -2, errmsg: "rate limited" })));
      if (sendMode === "reject") return Promise.reject(new TypeError("simulated transport failure"));
      return Promise.resolve(new Response(JSON.stringify({ ret: 0, errcode: 0 })));
    }
    return Promise.reject(new TypeError("simulated transport disabled"));
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (previousHome === undefined) delete process.env.MOMENTUM_HOME;
  else process.env.MOMENTUM_HOME = previousHome;
  fs.rmSync(home, { recursive: true, force: true });
});

function channelFixture(logError = vi.fn()) {
  return {
    logError,
    channel: new WechatChannelService({ agentService: {} as AgentService, resolveProjectPath: () => null, logError }),
  };
}

function channelState(service: WechatChannelService) {
  return service as unknown as {
    rememberContextToken(peer: string, token: string): void;
    contextTokens: Record<string, string>;
    lastPeerId: string | null;
  };
}

async function startAccount(service: WechatChannelService, accountId: string) {
  await service.start({ accountId, userId: "owner-" + accountId, token: "fake-login-token-" + accountId, baseUrl: "https://wechat.invalid", savedAt: "" });
}

function mlinFixture(channel: WechatChannelService, executeScheduledPrompt: (prompt: string) => Promise<string>, logError = vi.fn()) {
  return {
    logError,
    service: new MlinService({
      executeScheduledPrompt,
      notifyWechat: (key, notice) => channel.notifyScheduled(key, notice),
      listWechatTargets: () => channel.notificationTargets(),
      resolveWechatTarget: (key) => channel.resolveNotificationTarget(key),
      logError,
    }),
  };
}

function addBound(service: MlinService, targetKey: string, overrides: Partial<MlinScheduleInput> = {}) {
  const status = service.addSchedule({
    title: `G02_PRIVATE_TITLE_${SECRET}`,
    prompt: `G02_PRIVATE_PROMPT_${SECRET}`,
    kind: "interval",
    intervalMinutes: 60,
    enabled: true,
    notifyWechat: true,
    wechatNotifyTarget: targetKey,
    ...overrides,
  });
  return status.config.schedules[0]!.id;
}

describe("G02 普通 Mlin 定时通知收件人与内容边界", () => {
  it("两账号两联系人：仅已确认的 A→Alice 收固定状态，换号、B 消息、旧号重连、无令牌和失效均不改投", async () => {
    const { channel, logError } = channelFixture();
    await startAccount(channel, ACCOUNT_A);
    const state = channelState(channel);
    state.rememberContextToken(ALICE, TOKEN_A_ALICE);
    state.rememberContextToken(BOB, TOKEN_A_BOB);
    try {
      const targets = channel.notificationTargets();
      expect(targets).toHaveLength(2);
      const keys = targets.map(target => target.key);
      const serializedTargets = JSON.stringify(targets);
      for (const secret of [ACCOUNT_A, ALICE, BOB, TOKEN_A_ALICE, TOKEN_A_BOB]) expect(serializedTargets).not.toContain(secret);
      for (const key of keys) expect(key).toMatch(/^[0-9a-f]{64}$/);

      // 以第一个显式候选做确认；后续通过目标实际指向验证而不是相信标签。
      const chosenKey = keys[0]!;
      let executed = "";
      const { service: mlin, logError: mlinLog } = mlinFixture(channel, async () => executed);
      const id = addBound(mlin, chosenKey);
      executed = `${SECRET} reply D:\\private\\G02_SECRET_PATH.txt credential=${TOKEN_A_ALICE} tool_output=${SECRET}`;
      await mlin.runScheduleNow(id);
      expect(outbound).toHaveLength(1);
      const chosen = outbound[0]!;
      expect([ALICE, BOB]).toContain(chosen.peer);
      expect(chosen.text).toBe(COMPLETED);
      expect(chosen.token).toBe(chosen.peer === ALICE ? TOKEN_A_ALICE : TOKEN_A_BOB);
      for (const secret of [SECRET, "G02_PRIVATE_TITLE", "G02_PRIVATE_PROMPT", "G02_SECRET_PATH", "tool_output", TOKEN_A_ALICE, ACCOUNT_A]) {
        expect(chosen.text).not.toContain(secret);
      }
      expect(mlin.getStatus().notificationFeedback).toMatchObject({ scheduleId: id, outcome: "accepted" });
      const boundPeer = chosen.peer;

      // 另一位联系人 B 发普通消息：普通帮助回复保持可用，但定时通知仍只去原收件人。
      outbound = [];
      await channel.handleMessageForTest({
        message_id: "g02-bob-help",
        message_type: 1,
        from_user_id: boundPeer === BOB ? ALICE : BOB,
        context_token: "fresh-other-contact-token",
        item_list: [{ type: 1, text_item: { text: "/help" } }],
      });
      expect(outbound).toHaveLength(1);
      expect(outbound[0]!.peer).not.toBe(boundPeer);
      expect(outbound[0]!.text).toContain("微信助理可用指令");
      outbound = [];
      await mlin.runScheduleNow(id);
      expect(outbound).toHaveLength(1);
      expect(outbound[0]!.peer).toBe(boundPeer);
      expect(outbound[0]!.text).toBe(COMPLETED);

      // 切换到账号 B：即使 B 有活跃联系人并收到新消息，也不能解析 A 的目标或外发。
      outbound = [];
      await startAccount(channel, ACCOUNT_B);
      channelState(channel).rememberContextToken(CAROL, TOKEN_B_CAROL);
      channelState(channel).lastPeerId = CAROL;
      expect(channel.notificationTargets()).toHaveLength(1);
      expect(channel.notificationTargets()[0]!.key).not.toBe(chosenKey);
      await mlin.runScheduleNow(id);
      expect(outbound).toHaveLength(0);
      expect(mlin.getStatus().notificationFeedback).toMatchObject({ scheduleId: id, outcome: "blocked" });

      // 旧账号 A 重连且最近联系人是另一位：仅显式绑定仍有效，仍不发给最近联系人。
      await startAccount(channel, ACCOUNT_A);
      channelState(channel).lastPeerId = boundPeer === BOB ? ALICE : BOB;
      outbound = [];
      await mlin.runScheduleNow(id);
      expect(outbound).toHaveLength(1);
      expect(outbound[0]!.peer).toBe(boundPeer);
      expect(outbound[0]!.text).toBe(COMPLETED);
      expect(mlin.getStatus().notificationFeedback?.outcome).toBe("accepted");

      // 当前账号无令牌：阻塞，不改用历史令牌或最近联系人。
      const prefix = `${ACCOUNT_A}:`;
      const boundKey = Object.keys(channelState(channel).contextTokens).find(key => key.endsWith(`:${boundPeer}`));
      expect(boundKey?.startsWith(prefix)).toBe(true);
      delete channelState(channel).contextTokens[boundKey!];
      outbound = [];
      await mlin.runScheduleNow(id);
      expect(outbound).toHaveLength(0);
      expect(mlin.getStatus().notificationFeedback?.outcome).toBe("blocked");

      // 服务断开时也不能把失败当作受理。
      await channel.stop();
      await mlin.runScheduleNow(id);
      expect(outbound).toHaveLength(0);
      expect(mlin.getStatus().notificationFeedback?.outcome).toBe("blocked");

      // 重连从独立临时目录恢复令牌：只到原收件人；服务端拒绝失效/限流/网络错误均不标记受理。
      await startAccount(channel, ACCOUNT_A);
      for (const mode of ["stale", "ratelimit", "reject"] as const) {
        sendMode = mode;
        outbound = [];
        await mlin.runScheduleNow(id);
        expect(outbound).toHaveLength(1);
        expect(outbound[0]!.peer).toBe(boundPeer);
        expect(outbound[0]!.text).toBe(COMPLETED);
        expect(mlin.getStatus().notificationFeedback?.outcome).toBe("failed");
      }
      expect(logError.mock.calls.flat().join(" ")).not.toContain(SECRET);
      expect(mlinLog.mock.calls.flat().join(" ")).not.toContain(SECRET);

      // 撤销授权立即清除绑定，不依赖通道断开。
      sendMode = "ok";
      mlin.updateSchedule(id, { notifyWechat: false });
      expect(mlin.getConfig().schedules[0]!.wechatNotify).toBeUndefined();
      expect(mlin.getStatus().notificationFeedback).toBeUndefined();
      outbound = [];
      await mlin.runScheduleNow(id);
      expect(outbound).toHaveLength(0);
      expect(() => mlin.updateSchedule(id, { notifyWechat: true })).toThrow(/重新确认/);

      // 重启后原授权仍只对应原目标；无连接时暂停。
      mlin.updateSchedule(id, { notifyWechat: true, wechatNotifyTarget: chosenKey });
      const restartedChannel = channelFixture();
      await startAccount(restartedChannel.channel, ACCOUNT_A);
      const restarted = mlinFixture(restartedChannel.channel, async () => "ok");
      outbound = [];
      await restarted.service.runScheduleNow(id);
      expect(outbound).toHaveLength(1);
      expect(outbound[0]!.peer).toBe(boundPeer);
      expect(outbound[0]!.text).toBe(COMPLETED);
      await restartedChannel.channel.stop();
      outbound = [];
      await restarted.service.runScheduleNow(id);
      expect(outbound).toHaveLength(0);
      expect(restarted.service.getStatus().notificationFeedback?.outcome).toBe("blocked");
    } finally {
      await channel.stop();
    }
  });

  it("执行失败也只发固定失败状态，不含标题、原因、路径、回复或工具输出；送达失败不标成功", async () => {
    const { channel } = channelFixture();
    await startAccount(channel, ACCOUNT_A);
    channelState(channel).rememberContextToken(ALICE, TOKEN_A_ALICE);
    try {
      const key = channel.notificationTargets()[0]!.key;
      const { service, logError: mlinLog } = mlinFixture(channel, async () => { throw new Error(`${SECRET} C:\\Users\\private\\G02_SECRET_PATH.txt ${TOKEN_A_ALICE}`); });
      const id = addBound(service, key);
      await service.runScheduleNow(id);
      expect(outbound).toHaveLength(1);
      expect(outbound[0]).toMatchObject({ peer: ALICE, text: FAILED, token: TOKEN_A_ALICE });
      expect(outbound[0]!.text).not.toContain(SECRET);
      expect(outbound[0]!.text).not.toContain("G02_PRIVATE_TITLE");
      expect(service.getConfig().schedules[0]!.lastStatus).toBe("failed");
      expect(service.getStatus().notificationFeedback?.outcome).toBe("accepted");
      sendMode = "reject";
      outbound = [];
      await service.runScheduleNow(id);
      expect(service.getStatus().notificationFeedback?.outcome).toBe("failed");
      expect(mlinLog.mock.calls.flat().join(" ")).not.toContain(SECRET);
      expect(mlinLog.mock.calls.flat().join(" ")).not.toContain(TOKEN_A_ALICE);
      expect(mlinLog.mock.calls.flat().join(" ")).not.toContain("G02_PRIVATE_TITLE");
    } finally {
      await channel.stop();
    }
  });

  it("排队期间拒绝改目标；完成后更换目标必须提交新目标键并重新确认", async () => {
    const { channel } = channelFixture();
    await startAccount(channel, ACCOUNT_A);
    channelState(channel).rememberContextToken(ALICE, TOKEN_A_ALICE);
    channelState(channel).rememberContextToken(BOB, TOKEN_A_BOB);
    try {
      const targets = channel.notificationTargets();
      const alice = targets[0]!;
      const bob = targets[1]!;
      expect(alice.key).not.toBe(bob.key);
      expect(alice.label).toContain("#");
      let release: (() => void) | undefined;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const { service } = mlinFixture(channel, async () => { await gate; return SECRET; });
      const id = addBound(service, alice.key);
      const running = service.runScheduleNow(id);
      await Promise.resolve();
      expect(() => service.updateSchedule(id, { notifyWechat: true, wechatNotifyTarget: bob.key })).toThrow(/等待本次定时任务完成/);
      expect(() => service.updateSchedule(id, { notifyWechat: false })).toThrow(/等待本次定时任务完成/);
      release?.();
      await running;
      expect(outbound).toHaveLength(1);
      expect(outbound[0]!.peer).toBe(ALICE);
      outbound = [];
      service.updateSchedule(id, { notifyWechat: true, wechatNotifyTarget: bob.key });
      expect(service.getConfig().schedules[0]!.wechatNotify).toEqual({ targetKey: bob.key, content: "fixed_status" });
      await service.runScheduleNow(id);
      expect(outbound).toHaveLength(1);
      expect(outbound[0]!.peer).toBe(BOB);
      expect(outbound[0]!.text).toBe(COMPLETED);
    } finally {
      await channel.stop();
    }
  });

  it("旧计划只有开关无绑定或伪造键都不外发，保存后仍暂停直至明确确认", async () => {
    const legacy: MlinSchedule = {
      id: "g02-legacy", title: `G02_PRIVATE_TITLE_${SECRET}`, prompt: `G02_PRIVATE_PROMPT_${SECRET}`,
      kind: "interval", intervalMinutes: 60, enabled: true, notifyWechat: true, createdAt: 1,
      lastRunAt: 2, lastStatus: "success", lastSummary: `${SECRET} old reply`, legacyUnknown: "keep-me",
    } as MlinSchedule & { legacyUnknown: string };
    fs.writeFileSync(path.join(home, "mlin-config.json"), JSON.stringify({ name: "Mlin", persona: "p", rules: "r", primarySessionId: null, schedules: [legacy], legacyTop: "keep-top" }), "utf8");
    const { channel } = channelFixture();
    await startAccount(channel, ACCOUNT_A);
    channelState(channel).rememberContextToken(ALICE, TOKEN_A_ALICE);
    try {
      const key = channel.notificationTargets()[0]!.key;
      const { service } = mlinFixture(channel, async () => SECRET);
      const loaded = service.getConfig().schedules;
      expect(loaded).toHaveLength(1);
      expect(loaded.every(item => item.notifyWechat && item.wechatNotify === undefined)).toBe(true);
      await service.runScheduleNow("g02-legacy");
      expect(outbound).toHaveLength(0);
      expect(service.getStatus().notificationFeedback).toMatchObject({ scheduleId: "g02-legacy", outcome: "blocked" });
      const saved = JSON.parse(fs.readFileSync(path.join(home, "mlin-config.json"), "utf8")) as { schedules: Array<Record<string, unknown>>; legacyTop?: string };
      expect(saved.schedules[0]).toMatchObject({ id: "g02-legacy", notifyWechat: true, legacyUnknown: "keep-me" });
      expect(saved.legacyTop).toBe("keep-top");
      expect(saved.schedules[0]!.wechatNotify).toBeUndefined();
      expect(() => service.updateSchedule("g02-legacy", { title: "rename" })).not.toThrow();
      expect(service.getConfig().schedules.find(item => item.id === "g02-legacy")).toMatchObject({ id: "g02-legacy", notifyWechat: true });
      expect(service.getConfig().schedules.find(item => item.id === "g02-legacy")?.wechatNotify).toBeUndefined();
      expect(() => service.addSchedule({ title: "t", prompt: "p", kind: "interval", enabled: true, notifyWechat: true })).toThrow(/重新确认/);
      expect(() => service.addSchedule({ title: "t", prompt: "p", kind: "interval", enabled: true, notifyWechat: true, wechatNotifyTarget: "f".repeat(64) })).toThrow(/变化/);
      expect(() => service.addSchedule({ title: "t", prompt: "p", kind: "interval", enabled: true, notifyWechat: true, managed: true })).toThrow();
      service.updateSchedule("g02-legacy", { notifyWechat: true, wechatNotifyTarget: key });
      expect(service.getConfig().schedules.find(item => item.id === "g02-legacy")?.wechatNotify).toEqual({ targetKey: key, content: "fixed_status" });
      await service.runScheduleNow("g02-legacy");
      expect(outbound).toHaveLength(1);
      expect(outbound[0]).toMatchObject({ peer: ALICE, text: COMPLETED });
      expect(outbound[0]!.text).not.toContain(SECRET);
      // 托管任务仍不能启用微信，旧边界保留。
      expect(() => service.updateSchedule("g02-legacy", { managed: true, notifyWechat: true })).toThrow();
    } finally {
      await channel.stop();
    }
  });

  it("普通窗口状态投影移除回复正文、托管任务与原始标识，中英文固定状态说明一致", () => {
    const key = "a".repeat(64);
    const schedule: MlinSchedule = {
      id: "g02-public", title: "title", prompt: "prompt", kind: "interval", enabled: true,
      notifyWechat: true, wechatNotify: { targetKey: key, content: "fixed_status" }, createdAt: 1, lastSummary: `G02_PRIVATE_REPLY_${SECRET}`,
    };
    const managed: MlinSchedule = { ...schedule, id: "managed", managed: true, managedGeneration: "gen", managedSince: 1, notifyWechat: false, wechatNotify: undefined };
    const status: MlinStatus = {
      workspacePath: "D:/virtual/mlin", runningScheduleId: null, notificationFeedback: { scheduleId: "g02-public", outcome: "accepted", at: 2 },
      wechatTargets: [{ key, label: "GA…ATE → GA…ICE" }],
      config: { managedIdentity: "private-managed-identity", name: "Mlin", persona: "p", rules: "r", primarySessionId: "primary", schedules: [schedule, managed] },
    };
    const projection = publicMlinStatus(status);
    expect(projection.config.schedules.map(item => item.id)).toEqual(["g02-public"]);
    expect(JSON.stringify(projection)).not.toContain(SECRET);
    expect(JSON.stringify(projection)).not.toContain("private-managed-identity");
    expect(projection.config.schedules[0]!.wechatNotify).toEqual({ targetKey: key, content: "fixed_status" });
    const zh = JSON.parse(fs.readFileSync(path.join(__dirname, "../../shared/i18n/locales/zh-CN.json"), "utf8")) as Record<string, string>;
    const en = JSON.parse(fs.readFileSync(path.join(__dirname, "../../shared/i18n/locales/en.json"), "utf8")) as Record<string, string>;
    for (const keyName of ["ui.Mlin.notifyWechatLabel", "ui.Mlin.notifyWechatFixedHint", "ui.Mlin.notifyWechatLegacyPaused", "ui.Mlin.notifyWechatUnavailable", "ui.Mlin.notifyWechatAccepted", "ui.Mlin.notifyWechatBlocked", "ui.Mlin.notifyWechatFailed"]) {
      expect(zh[keyName]).toBeTruthy();
      expect(en[keyName]).toBeTruthy();
    }
    expect(zh["ui.Mlin.notifyWechatLabel"]).toContain("固定状态");
    expect(zh["ui.Mlin.notifyWechatLabel"]).not.toContain("摘要");
    expect(en["ui.Mlin.notifyWechatLabel"]).toContain("fixed status");
    expect(en["ui.Mlin.notifyWechatLabel"]).not.toContain("summary");
  });
});
