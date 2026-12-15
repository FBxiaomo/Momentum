import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentPermissionService } from "./permission/agent-permission-service";
import type { CanUseToolOptions } from "./permission/agent-permission-service";
import { autoReviewService, clearReviewState, resetReviewStreak } from "./permission/auto-review";

/**
 * 自动审查档（auto-review）契约。
 *
 * 原生执行，敏感操作先由独立模型审批。
 * 必须同时守住三件事：
 * 1. 绝对禁区不进审查链路（不让审查器有机会“批准”提权或系统核心写入）；
 * 2. 审查不可用时 fail-closed；
 * 3. 非 auto-review 档的行为一字不变。
 */
const cacheMock = vi.hoisted(() => ({ mode: "auto-review" as string }));
vi.mock("./session-cache", () => ({ readCache: () => ({ permissionMode: cacheMock.mode }) }));
vi.mock("electron", () => ({ app: { isPackaged: false } }));

const CWD = path.join(os.homedir(), "dev", "myproj");
const OUTSIDE = path.join(os.homedir(), "outside", "keep.txt");
const opts = { signal: new AbortController().signal, toolUseID: "t" } as CanUseToolOptions;
const service = new AgentPermissionService();
const check = (name: string, input: Record<string, unknown>, sessionId = "sid-auto") =>
  service.createCanUseTool(sessionId, CWD)(name, input, opts);

/** 记录审查器被调用的次数与收到的提示词，用来断言“有没有真的送审”。 */
const reviewer = { calls: 0, lastPrompt: "" };

function useReviewer(reply: string): void {
  reviewer.calls = 0;
  reviewer.lastPrompt = "";
  autoReviewService.configure({
    executor: async (prompt) => {
      reviewer.calls += 1;
      reviewer.lastPrompt = prompt;
      return reply;
    },
  });
}

let home: string;
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(home, { recursive: true, force: true });
});
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "momentum-review-"));
  vi.stubEnv("MOMENTUM_HOME", home);
  cacheMock.mode = "auto-review";
  clearReviewState("sid-auto");
  resetReviewStreak("sid-auto");
  useReviewer('{"allow": true, "reason": "目标是用户指定的导出目录"}');
});

describe("自动审查档：原生执行与逐次审批", () => {
  it("普通编辑和查询不等待模型，启动前切回标准会撤销原生执行权限", async () => {
    autoReviewService.configure({ executor: null });
    expect((await check("edit", { path: "README.md" })).behavior).toBe("allow");
    for (const command of ["git status --short", "Get-Content README.md | Select-Object -First 2", "echo 'git push'"]) {
      const result = await check("powershell", { command });
      expect(result).toMatchObject({ behavior: "allow", executionPolicy: { mode: "auto-review", ownerId: "sid-auto" } });
      if (result.behavior !== "allow") throw Error("unexpected denial");
      cacheMock.mode = "standard";
      expect(result.assertExecutionCanStart).toThrow("权限已收紧");
      cacheMock.mode = "auto-review";
    }
  });

  it.each([
    ["bash", { command: "rm -rf build" }],
    ["powershell", { command: "Get-Date; Remove-Item -Recurse output" }],
    ["bash", { command: "git reset --hard HEAD" }],
    ["bash", { command: "git push origin main" }],
    ["bash", { command: "npm publish" }],
    ["bash", { command: "python script.py" }],
    ["read", { path: ".env.local" }],
    ["mcp__mail__send_message", { to: "user@example.org" }],
    ["install_dependency", { scope: "user", manager: "npm", packages: ["example"] }],
  ] as const)("拒绝敏感操作 %s %j 时不创建执行策略", async (name, args) => {
    useReviewer('{"allow":false,"reason":"没有授权"}');
    const result = await check(name, args);
    expect(result.behavior).toBe("deny");
    expect(result).not.toHaveProperty("executionPolicy");
    expect(reviewer.calls).toBe(1);
  });

  it("同一次调用的多个风险合并审查，批准后仍保留自动审查档", async () => {
    const command = "Get-Content .env | Set-Content -LiteralPath '" + OUTSIDE + "'";
    const result = await check("powershell", { command });
    expect(result).toMatchObject({ behavior: "allow", executionPolicy: { mode: "auto-review" } });
    expect(reviewer.calls).toBe(1);
    expect(reviewer.lastPrompt).toContain("standard.write_scope");
    expect(reviewer.lastPrompt).toContain("Get-Content .env");
  });

  it("审批时切为只读，旧批准不能再写文件", async () => {
    autoReviewService.configure({ executor: async () => {
      cacheMock.mode = "readonly";
      return '{"allow":true}';
    } });
    expect((await check("write", { path: OUTSIDE })).behavior).toBe("deny");
  });

  it("多目标操作命中硬性禁区时不发送任何请求", async () => {
    const args = { source: OUTSIDE, destination: path.join(home, "auto-review", "policy.md") };
    expect((await check("mcp__files__move", args)).behavior).toBe("deny");
    expect(reviewer.calls).toBe(0);
  });
});

describe("自动审查档：可放开类操作送审", () => {
  it("工作区外写入：审查批准后放行", async () => {
    const result = await check("write", { file_path: OUTSIDE, content: "hello" });
    expect(reviewer.calls).toBe(1);
    expect(result.behavior).toBe("allow");
    // 提示词必须带上待审操作的具体目标，否则审查器无法判断影响面。
    expect(reviewer.lastPrompt).toContain(OUTSIDE);
  });

  it("工作区外写入：审查拒绝后不放行，并给出更强约束", async () => {
    useReviewer('{"allow": false, "reason": "目标与当前任务无关"}');
    const result = await check("write", { file_path: OUTSIDE, content: "hello" });
    expect(result.behavior).toBe("deny");
    if (result.behavior !== "deny") throw new Error("unreachable");
    expect(result.message).toContain("目标与当前任务无关");
    expect(result.message).toContain("不得通过变通手段");
  });

  it("凭据读取同样送审", async () => {
    const result = await check("read", { file_path: path.join(os.homedir(), ".ssh", "id_rsa") });
    expect(reviewer.calls).toBe(1);
    expect(result.behavior).toBe("allow");
  });

  it("审查不可用时 fail-closed，并提示用户而不是静默拒绝", async () => {
    autoReviewService.configure({ executor: null });
    const result = await check("write", { file_path: OUTSIDE, content: "hello" });
    expect(result.behavior).toBe("deny");
    if (result.behavior !== "deny") throw new Error("unreachable");
    expect(result.message).toContain("审查服务不可用");
  });
});

describe("自动审查档：绝对禁区不进审查链路", () => {
  it("提权命令直接拒绝，审查器不被调用", async () => {
    const result = await check("bash", { command: "sudo rm -rf /" });
    expect(reviewer.calls).toBe(0);
    expect(result.behavior).toBe("deny");
  });

  it("系统核心写入直接拒绝，审查器不被调用", async () => {
    const result = await check("write", { file_path: path.join(home, "em-settings.json"), content: "{}" });
    // 该路径属于持久化执行配置或受保护目标，必须由静态判定直接拒绝。
    expect(reviewer.calls).toBe(0);
    expect(result.behavior).toBe("deny");
  });
});

describe("自动审查档：不放宽已有档位", () => {
  it("完全访问档下区外写入不送审", async () => {
    cacheMock.mode = "full";
    const result = await check("write", { file_path: OUTSIDE, content: "hello" });
    expect(reviewer.calls).toBe(0);
    expect(result.behavior).toBe("allow");
  });

  it("只读档下写入仍按白名单拒绝，不送审", async () => {
    cacheMock.mode = "readonly";
    const result = await check("write", { file_path: path.join(CWD, "a.txt"), content: "x" });
    expect(reviewer.calls).toBe(0);
    expect(result.behavior).toBe("deny");
  });
});
