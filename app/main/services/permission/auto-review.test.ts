import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushMetrics } from "../performance-metrics";
import {
  AutoReviewService,
  REVIEW_TIMEOUT_MS,
  REVIEWABLE_RULES,
  clearReviewState,
  currentPolicy,
  loadPolicyFile,
  parseDecision,
  reviewBudgetExhausted,
  resetReviewStreak,
} from "./auto-review";

/** 每个用例独占一个 MOMENTUM_HOME，避免审查历史与策略文件写到真实用户目录。 */
const roots: string[] = [];

function fixture(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-auto-review-"));
  roots.push(root);
  process.env.MOMENTUM_HOME = root;
}

function request(overrides: Partial<Parameters<AutoReviewService["decide"]>[0]> = {}) {
  return {
    sessionId: "session-a",
    toolName: "write",
    rule: "standard.write_scope",
    operation: "write",
    target: "D:\\outside\\keep.txt",
    detail: "写入工作区外文件",
    input: { file_path: "D:\\outside\\keep.txt", content: "hello" },
    cwd: "D:\\project",
    mode: "auto-review",
    ...overrides,
  };
}

beforeEach(fixture);
afterEach(async () => {
  await flushMetrics();
  clearReviewState("session-a");
  clearReviewState("session-b");
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
  delete process.env.MOMENTUM_HOME;
});

describe("自动审查：范围与失败取向", () => {
  it("只接受可放开类规则", () => {
    expect(REVIEWABLE_RULES.has("standard.write_scope")).toBe(true);
    expect(REVIEWABLE_RULES.has("core.credential_read")).toBe(true);
    // 绝对禁区不在审查范围：它们必须由调用方一眼拒绝，绝不能进审查链路。
    expect(REVIEWABLE_RULES.has("core.privileged_operation")).toBe(false);
    expect(REVIEWABLE_RULES.has("core.protected_write")).toBe(false);
    expect(REVIEWABLE_RULES.has("backend.sandbox_unavailable")).toBe(false);
  });

  it("缺执行器时 fail-closed，且标记为不可用", async () => {
    const service = new AutoReviewService();
    const decision = await service.decide(request());
    expect(decision.allow).toBe(false);
    expect(decision.unavailable).toBe(true);
    expect(service.ready()).toBe(false);
  });

  it("非审查规则即使配了执行器也不放行", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => '{"allow": true, "reason": "ok"}' });
    const decision = await service.decide(request({ rule: "core.privileged_operation" }));
    expect(decision.allow).toBe(false);
    // 关键：执行器根本没被调用——范围外规则不能靠审查器“批准”绕过硬禁区。
    expect(decision.reason).toContain("不属于可审查范围");
  });
});

describe("自动审查：判定结果", () => {
  const shell = () => request({
    toolName: "powershell", rule: "review.command", operation: "execute", target: "npm",
    input: { command: "npm run build" },
  });

  it("只合并仍在等待的相同命令，拒绝只计一次，完成后重新审查", async () => {
    const service = new AutoReviewService();
    const executor = vi.fn(async () => '{"allow":false,"reason":"denied"}');
    service.configure({ executor });
    const results = await Promise.all(Array.from({ length: 8 }, () => service.decide(shell())));
    expect(executor).toHaveBeenCalledOnce();
    expect(results.every(item => !item.allow)).toBe(true);
    expect(reviewBudgetExhausted("session-a")).toBe(false);
    await service.decide(shell());
    expect(executor).toHaveBeenCalledTimes(2);
    expect(reviewBudgetExhausted("session-a")).toBe(false);
  });

  it("会话、目录、权限、命令、解释器、脱敏前参数或目标不同均独立送审", async () => {
    const service = new AutoReviewService();
    const executor = vi.fn(async () => '{"allow":true}');
    service.configure({ executor });
    const base = shell();
    const requests = [base, { ...base, sessionId: "session-b" }, { ...base, cwd: "D:\\other" },
      { ...base, mode: "standard" }, { ...base, toolName: "bash" },
      { ...base, input: { command: "npm run test" } },
      { ...base, input: { ...base.input, token: "one" } }, { ...base, input: { ...base.input, token: "two" } }];
    await Promise.all([...requests.map(item => service.decide(item)), service.decide(base, { userGoal: "other" }),
      service.decide(base, {}), service.decide(base, { userGoal: "未提供" })]);
    expect(executor).toHaveBeenCalledTimes(requests.length + 3);
  });

  it("重配审查器后旧请求的清理不能删除新请求", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => '{"allow":true}' });
    const old = service.decide(shell());
    let finish!: (result: string) => void;
    const executor = vi.fn(() => new Promise<string>(resolve => { finish = resolve; }));
    service.configure({ executor });
    const pending = service.decide(shell());
    await old;
    const duplicate = service.decide(shell());
    expect(executor).toHaveBeenCalledOnce();
    finish('{"allow":false}');
    for (const result of await Promise.all([pending, duplicate])) expect(result.allow).toBe(false);
  });

  it("共享超时拒绝后清理，后续调用可重试", async () => {
    vi.useFakeTimers();
    try {
      const service = new AutoReviewService();
      const executor = vi.fn(async () => '{"allow":true}').mockImplementationOnce(() => new Promise<string>(() => {}));
      service.configure({ executor });
      const pending = Promise.all([service.decide(shell()), service.decide(shell())]);
      await vi.advanceTimersByTimeAsync(REVIEW_TIMEOUT_MS);
      for (const result of await pending) expect(result).toMatchObject({ allow: false, timedOut: true });
      expect(executor).toHaveBeenCalledOnce();
      expect((await service.decide(shell())).allow).toBe(true);
      expect(executor).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it("审查执行器不响应中止时也能超时拒绝", async () => {
    vi.useFakeTimers();
    try {
      const service = new AutoReviewService();
      service.configure({ executor: () => new Promise(() => {}) });
      const result = service.decide(request());
      await vi.advanceTimersByTimeAsync(REVIEW_TIMEOUT_MS);
      await expect(result).resolves.toMatchObject({ allow: false, timedOut: true, unavailable: true });
    } finally { vi.useRealTimers(); }
  });

  it("完整保留长命令的尾部并隐藏敏感字段", async () => {
    const service = new AutoReviewService();
    const executor = vi.fn(async (_prompt: string) => '{"allow":false}');
    service.configure({ executor });
    await service.decide(request({ rule: "review.command", toolName: "bash",
      input: { command: "echo " + "a".repeat(5000) + "; git push", token: "private-value" } }));
    expect(executor.mock.calls[0]?.[0]).toContain("; git push");
    expect(executor.mock.calls[0]?.[0]).not.toContain("private-value");
  });

  it("批准时透传理由", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => '{"allow": true, "reason": "目标是用户指定的导出目录"}' });
    const decision = await service.decide(request());
    expect(decision).toMatchObject({ allow: true, reason: "目标是用户指定的导出目录" });
  });

  it("拒绝时透传理由", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => '{"allow": false, "reason": "目标与当前任务无关"}' });
    const decision = await service.decide(request());
    expect(decision.allow).toBe(false);
    expect(decision.reason).toBe("目标与当前任务无关");
    expect(decision.unavailable).toBeUndefined();
  });

  it("执行器抛错按不可用处理，不当作“操作不安全”", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => { throw new Error("network down"); } });
    const decision = await service.decide(request());
    expect(decision.allow).toBe(false);
    expect(decision.unavailable).toBe(true);
    // 不累积连续拒绝计数：失败不是拒绝证据。
    expect(reviewBudgetExhausted("session-a")).toBe(false);
  });

  it("审查历史落盘，且失败记 failed", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => { throw new Error("boom"); } });
    await service.decide(request());
    await flushMetrics();
    const file = path.join(process.env.MOMENTUM_HOME as string, "auto-review", "history.jsonl");
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toContain('"outcome":"failed"');
  });
});

describe("自动审查：输出解析", () => {
  it("容忍代码围栏与解释文字", () => {
    expect(parseDecision('结论如下：\n```json\n{"allow": true, "reason": "ok"}\n```')).toEqual({ allow: true, reason: "ok" });
  });

  it("接受 approved 别名", () => {
    expect(parseDecision('{"approved": false, "reason": "no"}')).toEqual({ allow: false, reason: "no" });
  });

  it("缺 allow 字段时不猜", () => {
    expect(parseDecision('{"reason": "maybe"}')).toBeNull();
  });

  it("相互矛盾的判定不能当作批准", () => {
    expect(parseDecision('{"allow":true} {"allow":false}')).toBeNull();
    expect(parseDecision('{"allow":true,"approved":false}')).toBeNull();
  });

  it("非 JSON 输出不猜", () => {
    expect(parseDecision("我觉得可以")).toBeNull();
  });

  it("解析失败按不可用拒绝", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => "我觉得可以" });
    const decision = await service.decide(request());
    expect(decision.allow).toBe(false);
    expect(decision.unavailable).toBe(true);
  });
});

describe("自动审查：拒绝预算", () => {
  it("连续三次拒绝即触发本轮上限", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => '{"allow": false, "reason": "unsafe"}' });
    for (let i = 0; i < 3; i += 1) await service.decide(request());
    expect(reviewBudgetExhausted("session-a")).toBe(true);
  });

  it("一次批准就清零连续计数", async () => {
    const service = new AutoReviewService();
    const replies = ['{"allow": false, "reason": "no"}', '{"allow": false, "reason": "no"}', '{"allow": true, "reason": "fine"}'];
    let index = 0;
    service.configure({ executor: async () => replies[index++] });
    for (const _ of replies) await service.decide(request());
    expect(reviewBudgetExhausted("session-a")).toBe(false);
  });

  it("新一轮只清连续计数，不清窗口统计", async () => {
    const service = new AutoReviewService();
    service.configure({ executor: async () => '{"allow": false, "reason": "no"}' });
    for (let i = 0; i < 3; i += 1) await service.decide(request());
    resetReviewStreak("session-a");
    // 连续计数已清零，但窗口里还是 3 次拒绝——不到窗口阈值（10），因此不应判满。
    expect(reviewBudgetExhausted("session-a")).toBe(false);
    for (let i = 0; i < 10; i += 1) await service.decide(request());
    expect(reviewBudgetExhausted("session-a")).toBe(true);
  });
});

describe("自动审查：策略文件", () => {
  it("策略文件非空时覆盖内置策略，空文件不覆盖", () => {
    const dir = path.join(process.env.MOMENTUM_HOME as string, "auto-review");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "policy.md");
    fs.writeFileSync(file, "自定义策略：只允许导出目录", "utf8");
    expect(loadPolicyFile(file)).toContain("自定义策略");
    expect(currentPolicy()).toContain("自定义策略");
    fs.writeFileSync(file, "   \n ", "utf8");
    // 空白策略会让审查器失去判据，必须回落到当前策略而不是接受空的。
    expect(loadPolicyFile(file)).toContain("自定义策略");
  });
});
