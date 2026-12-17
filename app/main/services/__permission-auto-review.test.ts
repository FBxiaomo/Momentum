import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { powerShellArgs, systemPowerShell } from "./sandbox/windows-command";
import { needsCommandReview } from "./permission/auto-review-risk";
import { flushMetrics } from "./performance-metrics";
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
afterEach(async () => {
  await flushMetrics();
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
  const queries = [
    "Get-ChildItem -File | Where-Object { $_.Length -gt 0 } | Select-Object -First 2 Name,Length",
    "Get-ChildItem |\r\n Where-Object { ($_.Name -like '*.json') -and (-not $_.PSIsContainer) } | Sort-Object Name",
    "Get-ChildItem -File | Where-Object {\n $_.Name -eq 'package.json'\n} | Select-Object Name",
    "(Get-Content -LiteralPath 'package.json').Length",
    "Get-Content .\\package.json | Select-String -Pattern 'name'",
    "Test-Path .\\package.json -PathType Leaf",
    "Get-Command node,git | Select-Object Name,Source",
    "Get-Content -Raw package.json", "$PSVersionTable.PSVersion", "node --version", "git --version",
    "git status --short", "git diff --stat", "git log -3 --oneline", "git branch --show-current", "git branch -a",
  ];

  it.each(queries)("只读命令不调用独立审查器 %s", async command => {
    expect(needsCommandReview(command, "powershell", CWD)).toBe(false);
    expect((await check("powershell", { command })).behavior).toBe("allow");
    expect(reviewer.calls).toBe(0);
  });

  it.skipIf(process.platform !== "win32")("在 Windows PowerShell 5.1 运行已获准的查询，单独计量权限耗时", async () => {
    const cwd = process.cwd();
    const canUse = service.createCanUseTool("sid-auto", cwd);
    const timings: number[] = [];
    for (const command of queries) {
      const started = performance.now();
      const result = await canUse("powershell", { command }, opts);
      timings.push(performance.now() - started);
      if (result.behavior !== "allow" || !result.executionPolicy) throw Error("query denied: " + command);
      // Only run static read fixtures. Never execute the adversarial cases below.
      if (command.startsWith("git ") && command !== "git --version") continue;
      const { stdout } = await promisify(execFile)(systemPowerShell(), powerShellArgs(command), {
        cwd, env: result.executionPolicy.environment, timeout: 15_000, windowsHide: true,
      });
      expect(stdout.trim().length).toBeGreaterThan(0);
    }
    expect(reviewer.calls).toBe(0);
    timings.sort((a, b) => a - b);
    console.log("auto-review permission ms", { count: timings.length, median: timings[Math.floor(timings.length / 2)], max: timings.at(-1) });
  }, 60_000);

  it.each([
    "Get-ChildItem | Where-Object { $_.Length -gt 0; Remove-Item x }",
    "Get-Content a | Set-Content b", "Get-Date | Out-File a", "iEx 'unknown'", "Invoke-WebRequest example.invalid",
    "IRM example.invalid", "Start-Process node", "npm install", "npm run build", "node x.js", "python x.py",
    ".\\unknown.ps1", "Get-Date > out", "Get-Content a 2>>log", "Get-Content $(Remove-Item x)",
    "Get-Content a; Set-Content b c", "Get-Date\nRemove-Item a", "Get-Content .env.local",
    "Get-Content '.ssh\\config'", "Get-Content ..\\secret", "Get-Content C:\\Windows\\win.ini",
    "Get-Content .mcp.json", "Get-Content .bashrc", "Get-Content .profile", "Get-Content .bash_profile",
    "Get-Content .envrc", "Get-Content CON", "Get-Item COM1.txt",
    "Get-Command -Name git -OutVariable localState", "Get-ChildItem -Force | Select-String -Pattern abc",
    "Get-Content \\\\host\\share\\data", "Test-Path Env:SECRET", "Get-Content .e?v", "Get-Content -Path:.env",
    "git branch new-name", "git branch -D test", "git branch --set-upstream-to=origin/test",
    "git diff --output=out", "git log --ext-diff", "git -c core.pager=custom log",
  ])("有副作用或敏感的命令必须被拒绝或送审 %s", async command => {
    useReviewer('{"allow":false}');
    expect(needsCommandReview(command, "powershell", CWD)).toBe(true);
    const result = await check("powershell", { command });
    expect(result.behavior).toBe("deny");
    expect(result).not.toHaveProperty("executionPolicy");
  });

  it("Bash 只放行完整只读管道，动态调用、重定向和选项仍送审", async () => {
    useReviewer('{"allow":false}');
    for (const command of ["git status --short", "cat README.md | head -n 2", "rg -n word src"]) {
      expect((await check("bash", { command })).behavior).toBe("allow");
    }
    expect(reviewer.calls).toBe(0);
    for (const command of ["echo $(unknown)", "cat .env", "echo x > out", "cat a | tee b", "rg --pre=custom word",
      "git branch feature", "grep -r example .", "cat .zshrc", "cat .mcp.json", "cat .bash_profile"]) {
      expect((await check("bash", { command })).behavior).toBe("deny");
    }
  });

  it("并发审批只请求一次，调用者仍独立检查取消和权限收紧", async () => {
    const cancel = new AbortController();
    const executor = vi.fn(async () => '{"allow":true}');
    autoReviewService.configure({ executor });
    const input = { command: "npm run build" };
    const canUse = service.createCanUseTool("sid-auto", CWD);
    const first = canUse("powershell", input, { ...opts, signal: cancel.signal });
    const second = canUse("powershell", { ...input }, { ...opts, toolUseID: "other" });
    cancel.abort();
    expect((await first).behavior).toBe("deny");
    const approved = await second;
    expect(approved.behavior).toBe("allow");
    expect(executor).toHaveBeenCalledOnce();
    cacheMock.mode = "readonly";
    if (approved.behavior === "allow") expect(approved.assertExecutionCanStart).toThrow("权限已收紧");
  });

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
