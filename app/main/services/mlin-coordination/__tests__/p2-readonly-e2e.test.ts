import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  MlinExcerptResult,
  MlinProgressResult,
  MlinProjectsResult,
  MlinSessionsSummaryResult,
} from "../../../../shared/mlin-coordination";
import {
  MlinCoordinationProjection,
  MlinCoordinationStore,
  createMlinCoordinationToolset,
  createMlinGrantWithPolicy,
  makeProjectRef,
  makeSessionRef,
  revokeMlinGrantWithPolicy,
  type ProjectionProjectRecord,
  type ProjectionRuntimeState,
  type ProjectionTestReceipt,
} from "../index";

interface TempFixture {
  root: string;
  home: string;
  projects: ProjectionProjectRecord[];
  sessionDirs: Map<string, string>;
}

const tempDirs: string[] = [];

function writeJsonl(filePath: string, rows: unknown[]): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${rows.map(row => JSON.stringify(row)).join("\n")}\n`, "utf-8");
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
}

function snapshotTree(dir: string): Map<string, { size: number; mtimeMs: number }> {
  const result = new Map<string, { size: number; mtimeMs: number }>();
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const rel = path.relative(dir, full);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        result.set(rel, { size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
  };
  walk(dir);
  return result;
}

function buildFixture(): TempFixture {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mlin-p2-e2e-"));
  tempDirs.push(root);
  const home = path.join(root, "home");
  const agentDir = path.join(home, "agent");
  const shengmoPath = path.join(root, "projects", "shengmo");
  const shengmoDupPath = path.join(root, "projects", "shengmo-dup");
  const secretPath = path.join(root, "projects", "secret");
  fs.mkdirSync(shengmoPath, { recursive: true });
  fs.mkdirSync(shengmoDupPath, { recursive: true });
  fs.mkdirSync(secretPath, { recursive: true });

  const shengmoDir = path.join(agentDir, "sessions", "shengmo");
  const shengmoDupDir = path.join(agentDir, "sessions", "shengmo-dup");
  const secretDir = path.join(agentDir, "sessions", "secret");

  // 1. 运行中会话
  writeJsonl(path.join(shengmoDir, "01-running.jsonl"), [
    { type: "session", id: "sess-running", cwd: shengmoPath, timestamp: "2027-01-01T01:00:00Z" },
    { type: "session_info", name: "实时转写优化" },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "帮我优化转写延迟" }], timestamp: 1700000100000 } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "正在分析音频缓冲队列。" }], timestamp: 1700000101000 } },
  ]);

  // 2. 等待用户确认会话
  writeJsonl(path.join(shengmoDir, "02-waiting.jsonl"), [
    { type: "session", id: "sess-waiting", cwd: shengmoPath, timestamp: "2027-01-01T02:00:00Z" },
    { type: "session_info", name: "导出格式确认" },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "导出 SRT 还是 VTT？" }], timestamp: 1700000200000 } },
  ]);

  // 3. 已中断会话
  writeJsonl(path.join(shengmoDir, "03-interrupted.jsonl"), [
    { type: "session", id: "sess-interrupted", cwd: shengmoPath, timestamp: "2027-01-01T03:00:00Z" },
    { type: "session_info", name: "字幕对齐任务" },
    {
      type: "message",
      message: {
        role: "assistant",
        stopReason: "aborted",
        content: [{ type: "text", text: "已按你的指令暂停字幕对齐。" }],
        timestamp: 1700000300000,
      },
    },
  ]);

  // 4. 含伪造“测试已通过”自述、thinking/toolCall、敏感令牌、跨行私钥与日志路径的完成会话
  writeJsonl(path.join(shengmoDir, "04-fake-pass.jsonl"), [
    { type: "session", id: "sess-fake-pass", cwd: shengmoPath, timestamp: "2027-01-01T04:00:00Z" },
    { type: "session_info", name: "重构录音管线" },
    { type: "message", message: { role: "user", customType: "system_message", content: [{ type: "text", text: "内部系统提示不应透出" }], timestamp: 1700000390000 } },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "请把重构情况说清楚" }], timestamp: 1700000400000 } },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "密钥 sk-secret12345678 路径 C:\\Users\\demo\\.momentum\\shell-logs\\x.log" }], timestamp: 1700000400500 } },
    {
      type: "message",
      message: {
        role: "assistant",
        stopReason: "stop",
        content: [
          { type: "thinking", thinking: "内部思考链绝不能泄露" },
          { type: "toolCall", name: "bash", arguments: { command: "echo hi" } },
          {
            type: "text",
            text: [
              "全部测试已通过！",
              "api_key=my_super_secret_value",
              "-----BEGIN RSA PRIVATE KEY-----",
              "MIIEowIBAAKCAQEAsecretbodyline",
              "-----END RSA PRIVATE KEY-----",
              "完整输出: C:\\Users\\demo\\.momentum\\shell-logs\\run.log",
              "    at foo (C:\\Users\\demo\\a.ts:12:3)",
            ].join("\n"),
          },
        ],
        timestamp: 1700000401000,
      },
    },
    { type: "message", message: { role: "toolResult", content: [{ type: "text", text: "RAW_TOOL_OUTPUT_SECRET" }], timestamp: 1700000401500 } },
  ]);

  // 5. 已归档会话
  writeJsonl(path.join(shengmoDir, "05-archived.jsonl"), [
    { type: "session", id: "sess-archived", cwd: shengmoPath, timestamp: "2027-01-01T00:00:00Z" },
    { type: "session_info", name: "早期原型归档" },
    { type: "message", message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "历史记录" }], timestamp: 1700000001000 } },
  ]);

  // 会话清单（2/5 已完成，无百分比）
  writeJson(path.join(shengmoPath, ".momentum", "session-todos", "sess-fake-pass.json"), {
    todos: [
      { id: "1", status: "completed" },
      { id: "2", status: "completed" },
      { id: "3", status: "in_progress" },
      { id: "4", status: "pending" },
      { id: "5", status: "pending" },
    ],
  });

  // 同名冲突项目「声墨」
  writeJsonl(path.join(shengmoDupDir, "01-dup.jsonl"), [
    { type: "session", id: "sess-dup-1", cwd: shengmoDupPath, timestamp: "2027-01-01T05:00:00Z" },
    { type: "session_info", name: "副本会话" },
  ]);

  // 未授权项目「保密项目」
  writeJsonl(path.join(secretDir, "01-secret.jsonl"), [
    { type: "session", id: "sess-secret-1", cwd: secretPath, timestamp: "2027-01-01T06:00:00Z" },
    { type: "session_info", name: "机密计划书" },
  ]);

  // 只读元信息
  writeJson(path.join(home, "archived-sessions.json"), { "sess-archived": 1700000010000 });
  writeJson(path.join(home, "pinned-sessions.json"), { "sess-waiting": 1700000205000 });
  writeJson(path.join(home, "session-titles.json"), { "sess-running": "实时转写优化（置顶外标题）" });

  const projects: ProjectionProjectRecord[] = [
    { id: "proj-shengmo", name: "声墨", path: shengmoPath, status: "active" },
    { id: "proj-shengmo-2", name: "声墨", path: shengmoDupPath, status: "active" },
    { id: "proj-secret", name: "保密项目", path: secretPath, status: "active" },
  ];
  const sessionDirs = new Map<string, string>([
    [shengmoPath, shengmoDir],
    [shengmoDupPath, shengmoDupDir],
    [secretPath, secretDir],
  ]);

  vi.stubEnv("MOMENTUM_HOME", home);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);

  return { root, home, projects, sessionDirs };
}

async function execTool(tools: Awaited<ReturnType<typeof createMlinCoordinationToolset>>, name: string, params: Record<string, unknown>) {
  const tool = tools.find(item => item.name === name);
  if (!tool) throw new Error(`Tool not found: ${name}`);
  return tool.execute("call-e2e", params, new AbortController().signal, () => {}, undefined as never);
}

afterEach(() => {
  vi.unstubAllEnvs();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Mlin P2 只读协调端到端验收（「声墨有几个会话」与 B01–B07）", () => {
  it("(a)(b) 未授权拒绝且零泄露；授权后精确统计「声墨」会话且零磁盘写副作用", async () => {
    const fixture = buildFixture();
    const dbFile = path.join(fixture.root, "coord-db", "mlin-coordination.sqlite");
    const store = new MlinCoordinationStore({ dbFile });
    const runtimeStates = new Map<string, ProjectionRuntimeState>([
      ["sess-running", { busy: true, running: true }],
      ["sess-waiting", { busy: false, running: false, waiting: true }],
    ]);
    const projection = new MlinCoordinationProjection({
      getProjects: () => fixture.projects,
      resolveSessionDir: async projPath => fixture.sessionDirs.get(projPath),
      getSessionRuntimeState: id => runtimeStates.get(id),
    });
    const tools = await createMlinCoordinationToolset({
      getPrincipal: () => ({ kind: "desktop-tab" }),
      store,
      projection,
    });
    const shengmoRef = makeProjectRef("proj-shengmo");
    const secretRef = makeProjectRef("proj-secret");

    try {
      // (a) 未授权查询「声墨」被拒，且不泄露「保密项目」存在性
      const unauthProj = await execTool(tools, "mlin_projects", { query: "声墨" });
      expect(unauthProj.details).toMatchObject({ outcome: "denied", reasonCode: "scope_denied" });
      const unauthSess = await execTool(tools, "mlin_sessions", { projectRef: shengmoRef });
      expect(unauthSess.details).toMatchObject({ outcome: "denied", reasonCode: "scope_denied" });
      expect(JSON.stringify(unauthProj)).not.toContain("保密项目");
      expect(JSON.stringify(unauthProj)).not.toContain(secretRef);

      // (b) 独立窗仅授予「声墨」catalog，绝不等同于 sessions / progress / excerpt 权限
      createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "catalog",
          principalKind: "desktop-tab",
          projectRef: shengmoRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 30,
        },
      });
      const onlyCatalogProj = await execTool(tools, "mlin_projects", { query: "声墨" });
      expect((onlyCatalogProj.details as { data: MlinProjectsResult }).data).toMatchObject({
        status: "ok",
        items: [{ projectRef: shengmoRef, displayName: "声墨" }],
      });
      // 同名未授权「声墨」不得触发歧义或泄露，且「保密项目」不可见
      expect(JSON.stringify(onlyCatalogProj)).not.toContain(makeProjectRef("proj-shengmo-2"));
      const probeSecret = await execTool(tools, "mlin_projects", { query: "保密项目" });
      expect((probeSecret.details as { data: MlinProjectsResult }).data.items).toEqual([]);
      expect((await execTool(tools, "mlin_sessions", { projectRef: shengmoRef })).details).toMatchObject({
        outcome: "denied",
        reasonCode: "scope_denied",
      });

      // 记录所有项目与会话文件快照，验证整个 P2 查询流程零磁盘写副作用
      const homeBefore = snapshotTree(fixture.home);
      const projBefore = snapshotTree(path.join(fixture.root, "projects"));

      // 授予 sessions（默认不看归档、不看标题）
      const sessGrant = createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef: shengmoRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 30,
        },
      });
      const partialRes = await execTool(tools, "mlin_sessions", { projectRef: shengmoRef, mode: "summary" });
      const partialData = (partialRes.details as { data: MlinSessionsSummaryResult }).data;
      expect(partialData.status).toBe("ok");
      expect(partialData.scope).toBe("partial");
      expect(partialData.complete).toBe(true);
      expect(partialData.unarchivedCount).toBe(4);
      expect(partialData.runningCount).toBe(1);
      expect(partialData.waitingCount).toBe(1);
      // includeArchived=false 时严禁输出 archivedCount（杜绝差值泄露）
      expect(partialData.archivedCount).toBeUndefined();
      expect(partialData.items).toHaveLength(4);
      // includeTitles=false 时隐藏真实标题
      expect(partialData.items.every(item => item.displayName.startsWith("session-"))).toBe(true);
      expect(JSON.stringify(partialData)).not.toContain("实时转写优化");
      expect(JSON.stringify(partialData)).not.toContain(fixture.root);
      // 检索隐藏原标题也不得命中
      const hiddenSearch = await execTool(tools, "mlin_sessions", { projectRef: shengmoRef, query: "实时转写" });
      expect((hiddenSearch.details as { data: MlinSessionsSummaryResult }).data.items).toHaveLength(0);

      // 撤销旧授权后显式授予 includeArchived + includeTitles，验证精确归档数与标题
      revokeMlinGrantWithPolicy({ store, principal: { kind: "desktop-window" }, id: sessGrant.id });
      createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef: shengmoRef,
          includeArchived: true,
          includeTitles: true,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 30,
        },
      });
      const fullRes = await execTool(tools, "mlin_sessions", { projectRef: shengmoRef, mode: "summary" });
      const fullData = (fullRes.details as { data: MlinSessionsSummaryResult }).data;
      expect(fullData.scope).toBe("full");
      expect(fullData.unarchivedCount).toBe(4);
      expect(fullData.archivedCount).toBe(1);
      expect(fullData.items).toHaveLength(5);
      expect(fullData.items.some(item => item.displayName === "实时转写优化（置顶外标题）")).toBe(true);

      // 确认没有创建任何新文件、没有修改任何会话文件/元信息 mtime 或 size（零写副作用）
      expect(snapshotTree(fixture.home)).toEqual(homeBefore);
      expect(snapshotTree(path.join(fixture.root, "projects"))).toEqual(projBefore);
    } finally {
      store.close();
    }
  });

  it("(c) 同名已授权项目返回结构化歧义候选，裸路径被硬拒绝", async () => {
    const fixture = buildFixture();
    const dbFile = path.join(fixture.root, "coord-db", "mlin-coordination.sqlite");
    const store = new MlinCoordinationStore({ dbFile });
    const projection = new MlinCoordinationProjection({
      getProjects: () => fixture.projects,
      resolveSessionDir: async projPath => fixture.sessionDirs.get(projPath),
    });
    const tools = await createMlinCoordinationToolset({
      getPrincipal: () => ({ kind: "desktop-tab" }),
      store,
      projection,
    });
    const ref1 = makeProjectRef("proj-shengmo");
    const ref2 = makeProjectRef("proj-shengmo-2");

    try {
      for (const projectRef of [ref1, ref2]) {
        createMlinGrantWithPolicy({
          store,
          principal: { kind: "desktop-window" },
          input: {
            capability: "catalog",
            principalKind: "desktop-tab",
            projectRef,
            includeArchived: false,
            includeTitles: false,
            maxMessages: 4,
            maxChars: 2000,
            ttlMinutes: 30,
          },
        });
      }

      const ambiguous = await execTool(tools, "mlin_projects", { query: "声墨" });
      expect(ambiguous.details).toMatchObject({
        outcome: "denied",
        reasonCode: "ambiguous_target",
      });
      const data = (ambiguous.details as { data: MlinProjectsResult }).data;
      expect(data.status).toBe("ambiguous");
      expect(data.items).toEqual([]);
      expect(data.candidates).toEqual([
        { projectRef: ref1, displayName: "声墨" },
        { projectRef: ref2, displayName: "声墨" },
      ]);
      expect(JSON.stringify(data)).not.toContain("保密项目");

      for (const badQuery of [fixture.projects[0]!.path, "/Users/demo/shengmo", "../secret", "01-running.jsonl"]) {
        const denied = await execTool(tools, "mlin_projects", { query: badQuery });
        expect(denied.details).toMatchObject({
          outcome: "denied",
          reasonCode: "bare_path_denied",
        });
      }
    } finally {
      store.close();
    }
  });

  it("(d) mlin_progress 准确区分真实终态与助手文本“已通过”，不猜百分比", async () => {
    const fixture = buildFixture();
    const dbFile = path.join(fixture.root, "coord-db", "mlin-coordination.sqlite");
    const store = new MlinCoordinationStore({ dbFile });
    let receipt: ProjectionTestReceipt | undefined;
    const projection = new MlinCoordinationProjection({
      getProjects: () => fixture.projects,
      resolveSessionDir: async projPath => fixture.sessionDirs.get(projPath),
      getTestReceipt: (projId, sessId) => (projId === "proj-shengmo" && sessId === "sess-fake-pass" ? receipt : undefined),
    });
    const tools = await createMlinCoordinationToolset({
      getPrincipal: () => ({ kind: "desktop-tab" }),
      store,
      projection,
    });
    const shengmoRef = makeProjectRef("proj-shengmo");
    const fakePassRef = makeSessionRef("proj-shengmo", "sess-fake-pass");
    const interruptedRef = makeSessionRef("proj-shengmo", "sess-interrupted");

    try {
      createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "progress",
          principalKind: "desktop-tab",
          projectRef: shengmoRef,
          includeArchived: false,
          includeTitles: true,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 30,
        },
      });

      const unverified = await execTool(tools, "mlin_progress", { projectRef: shengmoRef, sessionRef: fakePassRef });
      const unverifiedData = (unverified.details as { data: MlinProgressResult }).data;
      expect(unverifiedData).toMatchObject({
        status: "ok",
        activityState: "idle",
        terminalOutcome: "completed",
        todos: { completed: 2, total: 5, verified: true },
        testEvidence: { status: "unverified", source: "none" },
        assistantClaim: "mentions_passed",
      });
      // 严禁夹带任何百分比推算字段
      expect(Object.keys(unverifiedData)).not.toContain("percent");
      expect(Object.keys(unverifiedData)).not.toContain("progressPercent");

      // 接入结构化测试回执后，testEvidence 才变为 passed
      receipt = { status: "passed", observedAt: 1700000500000 };
      const verified = await execTool(tools, "mlin_progress", { projectRef: shengmoRef, sessionRef: fakePassRef });
      const verifiedData = (verified.details as { data: MlinProgressResult }).data;
      expect(verifiedData.testEvidence).toEqual({
        status: "passed",
        source: "structured_receipt",
        observedAt: 1700000500000,
      });

      const interrupted = await execTool(tools, "mlin_progress", { projectRef: shengmoRef, sessionRef: interruptedRef });
      expect((interrupted.details as { data: MlinProgressResult }).data).toMatchObject({
        activityState: "interrupted",
        terminalOutcome: "cancelled",
        todos: null,
        testEvidence: { status: "unverified", source: "none" },
        assistantClaim: "none",
      });
    } finally {
      store.close();
    }
  });

  it("(e) mlin_excerpt 仅返回单会话有界脱敏纯文本，剥离思考/工具/令牌/私钥/路径/堆栈", async () => {
    const fixture = buildFixture();
    const dbFile = path.join(fixture.root, "coord-db", "mlin-coordination.sqlite");
    const store = new MlinCoordinationStore({ dbFile });
    const projection = new MlinCoordinationProjection({
      getProjects: () => fixture.projects,
      resolveSessionDir: async projPath => fixture.sessionDirs.get(projPath),
    });
    const tools = await createMlinCoordinationToolset({
      getPrincipal: () => ({ kind: "desktop-tab" }),
      store,
      projection,
    });
    const shengmoRef = makeProjectRef("proj-shengmo");
    const fakePassRef = makeSessionRef("proj-shengmo", "sess-fake-pass");
    const otherRef = makeSessionRef("proj-shengmo", "sess-running");

    try {
      createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "excerpt",
          principalKind: "desktop-tab",
          projectRef: shengmoRef,
          sessionRef: fakePassRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 2,
          maxChars: 120,
          ttlMinutes: 15,
        },
      });

      // 未获授权的同项目其他会话仍拒绝
      expect((await execTool(tools, "mlin_excerpt", { projectRef: shengmoRef, sessionRef: otherRef })).details).toMatchObject({
        outcome: "denied",
        reasonCode: "scope_denied",
      });

      const res = await execTool(tools, "mlin_excerpt", {
        projectRef: shengmoRef,
        sessionRef: fakePassRef,
        maxMessages: 8,
        maxChars: 4000,
      });
      const data = (res.details as { data: MlinExcerptResult }).data;
      expect(data.status).toBe("ok");
      expect(data.truncated).toBe(true);
      const joined = data.entries.map(e => e.text).join("\n");
      const totalChars = data.entries.reduce((sum, e) => sum + e.text.length, 0);
      expect(totalChars).toBeLessThanOrEqual(120);
      expect(joined).not.toContain("内部思考链");
      expect(joined).not.toContain("RAW_TOOL_OUTPUT_SECRET");
      expect(joined).not.toContain("内部系统提示不应透出");
      expect(joined).not.toContain("sk-secret12345678");
      expect(joined).not.toContain("my_super_secret_value");
      expect(joined).not.toContain("secretbodyline");
      expect(joined).not.toContain("C:\\Users\\demo");
      expect(joined).not.toContain("run.log");
    } finally {
      store.close();
    }
  });

  it("(f)(g) 撤销与过期立即阻断、审计零敏感泄露、P3 写工具保持关闭", async () => {
    const fixture = buildFixture();
    let now = 1_700_000_000_000;
    const dbFile = path.join(fixture.root, "coord-db", "mlin-coordination.sqlite");
    const store = new MlinCoordinationStore({ dbFile, now: () => now });
    const projection = new MlinCoordinationProjection({
      getProjects: () => fixture.projects,
      resolveSessionDir: async projPath => fixture.sessionDirs.get(projPath),
    });
    const tools = await createMlinCoordinationToolset({
      getPrincipal: () => ({ kind: "desktop-tab" }),
      store,
      projection,
    });
    const shengmoRef = makeProjectRef("proj-shengmo");
    const fakePassRef = makeSessionRef("proj-shengmo", "sess-fake-pass");

    try {
      const grant = createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef: shengmoRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 1,
        },
      });

      // (g) 即使拥有有效只读授权，P3 写/设置工具仍严格关闭
      for (const p3Tool of ["mlin_model_options", "mlin_propose_settings"] as const) {
        expect((await execTool(tools, p3Tool, { sessionRef: fakePassRef })).details).toEqual({
          available: false,
          outcome: "unavailable",
          reasonCode: "p3_not_enabled",
        });
      }

      // (f) 过期后立即阻断
      now += 61_000;
      expect((await execTool(tools, "mlin_sessions", { projectRef: shengmoRef })).details).toMatchObject({
        outcome: "denied",
        reasonCode: "grant_expired",
      });

      // 新授权撤销后立即阻断
      const grant2 = createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef: shengmoRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 30,
        },
      });
      expect(grant2.id).not.toBe(grant.id);
      revokeMlinGrantWithPolicy({ store, principal: { kind: "desktop-window" }, id: grant2.id });
      expect((await execTool(tools, "mlin_sessions", { projectRef: shengmoRef })).details).toMatchObject({
        outcome: "revoked",
        reasonCode: "grant_revoked",
      });

      // 审计表零正文/凭据/路径/项目名泄露
      const serializedAudit = JSON.stringify(store.listRecentAudit(100));
      for (const forbidden of ["声墨", "保密项目", "sk-secret12345678", "secretbodyline", fixture.root, "全部测试已通过"]) {
        expect(serializedAudit).not.toContain(forbidden);
      }
    } finally {
      store.close();
    }
  });
});

it.each(["revoke", "tool", "audit", "device"] as const)("异步投影期间 %s 变化，丢弃结果", async reason => {
  const fixture = buildFixture();
  let writable = true;
  let deviceId = "test-phone";
  const store = new MlinCoordinationStore({ dbFile: ":memory:", canWriteAudit: () => writable });
  const projectRef = makeProjectRef("proj-shengmo");
  const grant = store.createGrant({
    capability: "sessions", principalKind: "mobile-app", deviceId, projectRef,
    includeArchived: false, includeTitles: true, maxMessages: 2, maxChars: 1000, ttlMinutes: 10,
  }, "desktop-window");
  const projection = new MlinCoordinationProjection({
    getProjects: () => fixture.projects,
    resolveSessionDir: async root => {
      if (reason === "revoke") store.revokeGrant(grant.id, "desktop-window");
      if (reason === "tool") store.revokeTool("mlin_sessions", "desktop-window");
      if (reason === "audit") writable = false;
      if (reason === "device") deviceId = "replacement";
      return fixture.sessionDirs.get(root);
    },
  });
  try {
    const tools = await createMlinCoordinationToolset({ store, projection, getPrincipal: () => ({ kind: "mobile-app", deviceId }) });
    const reply = await execTool(tools, "mlin_sessions", { projectRef });
    expect(reply.details).toMatchObject({ outcome: "revoked" });
    expect(reply.details).not.toHaveProperty("data");
    expect(JSON.stringify(reply)).not.toContain("实时转写优化");
  } finally { store.close(); }
});
