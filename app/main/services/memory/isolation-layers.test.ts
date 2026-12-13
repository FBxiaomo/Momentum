import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Store } from "../store";
import type { MemoryPort } from "./client";
import { MemoryDatabase } from "./database";
import { upsertDocumentEntry } from "./document-store";
import { MemoryService, type MemorySessionContext } from "./service";
import { createMemoryTool } from "../tools/memory-tool";
import { createOtherSessionsTool } from "../tools/other-sessions-tool";

vi.mock("../session-cache", () => ({ readCache: () => undefined }));
vi.mock("../pi-sdk", () => ({
  getDefineToolFn: async () => ((definition: unknown) => definition),
  getSessionDataHelpers: async () => ({
    currentVersion: 3,
    buildSessionProjection: (entries: Array<{ type?: string; message?: unknown }>) => ({
      entries: entries.map((sourceEntry) => ({
        sourceEntry,
        messages: sourceEntry.type === "message" ? [sourceEntry.message] : [],
      })),
    }),
  }),
}));

const fixtures: Array<{ root: string; db: MemoryDatabase; service: MemoryService }> = [];

afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    await fixture.service.close();
    if (fixture.db.db.isOpen) fixture.db.close();
    fs.rmSync(fixture.root, { recursive: true, force: true });
  }
});

async function createIsolationFixture(opts?: { background?: boolean }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-isolation-layers-"));
  const projectAPath = path.join(root, "workspace-a");
  const projectBPath = path.join(root, "workspace-b");
  const assistantPath = path.join(root, "mlin-workspace");
  fs.mkdirSync(projectAPath, { recursive: true });
  fs.mkdirSync(projectBPath, { recursive: true });
  fs.mkdirSync(assistantPath, { recursive: true });

  const dbFile = path.join(root, "memory", "memory.sqlite");
  const db = new MemoryDatabase(dbFile);
  let settings = { memory: { enabled: true, background: Boolean(opts?.background), enabledAt: 0 } };
  const projects = [
    { id: "proj-a", name: "Project Alpha", path: projectAPath, createdAt: new Date(0).toISOString() },
    { id: "proj-b", name: "Project Beta", path: projectBPath, createdAt: new Date(0).toISOString() },
  ];
  const store = {
    getDataDir: () => root,
    getProjects: () => projects,
    getSettings: () => settings,
    saveSettings: (next: typeof settings) => { settings = next; },
  } as unknown as Store;

  const sources = new Map<string, unknown[]>();
  const complete = vi.fn(async (_model: unknown, _request: { messages: Array<{ content: string }> }) => ({
    role: "assistant" as const,
    content: [{ type: "text" as const, text: JSON.stringify({ items: [] }) }],
    stopReason: "stop" as const,
    usage: { input: 50, output: 20, cacheRead: 0, cacheWrite: 0 },
  }));
  const port = {
    call: async (method: string, ...args: unknown[]) => (db as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!(...args),
  } as MemoryPort;
  const service = new MemoryService(store, {
    sessionDirectory: async () => root,
    port,
    busy: () => false,
    getSession: (id) => (sources.has(id) ? { entries: sources.get(id)! } : undefined),
    getBackend: async () => ({ model: { id: "fake", contextWindow: 100_000 }, runtime: { completeSimple: complete } }) as never,
  });
  await service.initialize();
  fixtures.push({ root, db, service });

  const makeContext = (sessionId: string, projectPath: string, userText: string): MemorySessionContext => {
    const now = Date.now();
    const entries = [
      { type: "message", id: `${sessionId}-u`, parentId: null, timestamp: new Date(now).toISOString(), message: { role: "user", content: userText, timestamp: now } },
      { type: "message", id: `${sessionId}-a`, parentId: `${sessionId}-u`, timestamp: new Date(now + 1).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "收到" }], stopReason: "stop", timestamp: now + 1 } },
    ];
    sources.set(sessionId, entries);
    return { sessionId, projectPath, entries, projection: [], usage: { tokens: 500, contextWindow: 100_000 } };
  };

  return { root, dbFile, db, service, complete, projectAPath, projectBPath, assistantPath, makeContext, sources };
}

describe("记忆分层严格隔离（全局 / 项目 A / 项目 B / 情景 / 语义 / 工作区）", () => {
  it("物理文件完全隔离：全局与各项目拥有独立的 MEMORY.md 与经验目录，支持按 projectId 独立读写编辑", async () => {
    const f = await createIsolationFixture();
    const gPref = f.db.save({ kind: "preference", text: "全局偏好：回复尽量简洁" }, { confirmed: true, source: { type: "manual", ref: "g-pref" } }).item;
    const aDec = f.db.save({ kind: "decision", text: "Alpha 使用 PostgreSQL" }, { projectId: "proj-a", confirmed: true, source: { type: "manual", ref: "a-dec" } }).item;
    const bDec = f.db.save({ kind: "decision", text: "Beta 使用 SQLite" }, { projectId: "proj-b", confirmed: true, source: { type: "manual", ref: "b-dec" } }).item;

    const globalDoc = await f.service.readDocument();
    const aDoc = await f.service.readDocument("proj-a");
    const bDoc = await f.service.readDocument("proj-b");

    expect(globalDoc.file).toBe(path.join(f.root, "memory", "MEMORY.md"));
    expect(aDoc.file).toBe(path.join(f.root, "memory", "projects", "proj-a", "MEMORY.md"));
    expect(bDoc.file).toBe(path.join(f.root, "memory", "projects", "proj-b", "MEMORY.md"));

    expect(globalDoc.content).toContain(gPref.text);
    expect(globalDoc.content).not.toContain(aDec.text);
    expect(globalDoc.content).not.toContain(bDec.text);

    expect(aDoc.content).toContain(aDec.text);
    expect(aDoc.content).not.toContain(gPref.text);
    expect(aDoc.content).not.toContain(bDec.text);

    expect(bDoc.content).toContain(bDec.text);
    expect(bDoc.content).not.toContain(gPref.text);
    expect(bDoc.content).not.toContain(aDec.text);

    // 设置页按 projectId 编辑项目 A 记忆时，不影响全局与项目 B
    const editableA = await f.service.readEditableDocument("proj-a");
    await f.service.saveDocument(editableA.content.replace(aDec.text, "Alpha 使用 PostgreSQL 16"), editableA.hash, "proj-a");
    expect((await f.service.readDocument("proj-a")).content).toContain("Alpha 使用 PostgreSQL 16");
    expect((await f.service.readDocument("proj-b")).content).toContain(bDec.text);
    expect((await f.service.readDocument()).content).toContain(gPref.text);
  });

  it("自动迁移旧版混存在全局 MEMORY.md 中的项目条目至独立项目目录且零数据丢失", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "em-memory-legacy-migrate-"));
    const dbFile = path.join(root, "memory", "memory.sqlite");
    const globalFile = path.join(root, "memory", "MEMORY.md");
    const db1 = new MemoryDatabase(dbFile);
    try {
      const g = db1.save({ kind: "preference", text: "全局偏好保持在根目录" }, { confirmed: true, source: { type: "manual", ref: "g" } }).item;
      const p = db1.save({ kind: "decision", text: "旧版项目决定需要自动拆分" }, { projectId: "legacy-p", confirmed: true, source: { type: "manual", ref: "p" } }).item;

      // 模拟旧版本：把项目条目人为放回全局 MEMORY.md 并清除迁移标记
      const projFile = path.join(root, "memory", "projects", "legacy-p", "MEMORY.md");
      fs.rmSync(projFile, { force: true });
      upsertDocumentEntry(globalFile, { key: p.key, text: p.text, kind: p.kind, dbRevision: p.revision });
      const row = db1.db.prepare("SELECT json FROM memory WHERE key=?").get(p.key) as { json: string };
      const stored = JSON.parse(row.json) as Record<string, unknown>;
      stored.bodyFile = "MEMORY.md";
      db1.db.prepare("UPDATE memory SET json=? WHERE key=?").run(JSON.stringify(stored), p.key);
      db1.db.prepare("DELETE FROM metadata WHERE key='projectFilesIsolated'").run();
      db1.close();

      // 重新打开数据库应自动完成迁移
      const db2 = new MemoryDatabase(dbFile);
      try {
        expect(db2.metadata<boolean>("projectFilesIsolated")).toBe(true);
        expect(fs.readFileSync(globalFile, "utf8")).toContain(g.text);
        expect(fs.readFileSync(globalFile, "utf8")).not.toContain(p.text);
        expect(fs.readFileSync(projFile, "utf8")).toContain(p.text);
        expect(db2.get(p.key, "legacy-p")?.text).toBe(p.text);
        expect(db2.get(g.key)?.text).toBe(g.text);
      } finally {
        db2.close();
      }
    } finally {
      if (db1.db.isOpen) db1.close();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("情景记忆（activity / attention / scope=recent）严格按 project_id 隔离，绝不跨项目或全局串味", async () => {
    const f = await createIsolationFixture();
    const gEvent = f.db.save({ kind: "activity", text: "助手里讨论的周末旅行安排" }, { confirmed: true, source: { type: "manual", ref: "g-act" } }).item;
    const gAttn = f.db.save({ kind: "attention", text: "助手里记录的待办事项" }, { confirmed: true, source: { type: "manual", ref: "g-attn" } }).item;
    const aEvent = f.db.save({ kind: "activity", text: "Alpha 完成支付网关改造" }, { projectId: "proj-a", confirmed: true, source: { type: "manual", ref: "a-act" } }).item;
    const bEvent = f.db.save({ kind: "activity", text: "Beta 发布移动端安装包" }, { projectId: "proj-b", confirmed: true, source: { type: "manual", ref: "b-act" } }).item;

    // 默认查询、scope=recent、scope=both 均严守情景记忆隔离
    const ctxA = f.makeContext("s-a", f.projectAPath, "查看近期进度");
    const ctxB = f.makeContext("s-b", f.projectBPath, "查看近期进度");
    const ctxAssistant = f.makeContext("s-mlin", f.assistantPath, "查看近期事项");

    const qARecent = await f.service.query(ctxA, { scope: "recent" });
    expect(qARecent.items.map((i) => i.key)).toEqual([aEvent.key]);

    const qABoth = await f.service.query(ctxA, { scope: "both" });
    expect(qABoth.items.map((i) => i.key)).toEqual([aEvent.key]);
    expect(qABoth.items.map((i) => i.key)).not.toContain(gEvent.key);
    expect(qABoth.items.map((i) => i.key)).not.toContain(gAttn.key);
    expect(qABoth.items.map((i) => i.key)).not.toContain(bEvent.key);

    const qBRecent = await f.service.query(ctxB, { scope: "recent" });
    expect(qBRecent.items.map((i) => i.key)).toEqual([bEvent.key]);

    const qAssistant = await f.service.query(ctxAssistant, { scope: "recent" });
    expect(qAssistant.items.map((i) => i.key)).toEqual([gEvent.key]);

    // 项目 A 尝试通过 memory tool 直接 read 全局情景记忆或项目 B 记忆会被拒绝
    const toolA = await createMemoryTool(f.service, () => ctxA);
    await expect(toolA.execute("r1", { action: "read", key: gEvent.key }, new AbortController().signal, undefined, {} as never)).rejects.toThrow("不存在或不属于当前范围");
    await expect(toolA.execute("r2", { action: "read", key: bEvent.key }, new AbortController().signal, undefined, {} as never)).rejects.toThrow("跨项目");
  });

  it("语义记忆拆两级：全局偏好/背景可只读共享给项目，项目决策/规则严格隔离且不可修改全局", async () => {
    const f = await createIsolationFixture();
    const gPref = f.db.save({ kind: "preference", text: "偏好使用 pnpm 与中文注释" }, { confirmed: true, source: { type: "manual", ref: "g-pref" } }).item;
    const gBg = f.db.save({ kind: "background", text: "主力开发机为 Windows 11" }, { confirmed: true, source: { type: "manual", ref: "g-bg" } }).item;
    const gAttn = f.db.save({ kind: "attention", text: "助手私事：周五去体检" }, { confirmed: true, source: { type: "manual", ref: "g-attn" } }).item;
    const aDec = f.db.save({ kind: "decision", text: "Alpha 接口鉴权统一使用 JWT" }, { projectId: "proj-a", confirmed: true, source: { type: "manual", ref: "a-dec" } }).item;
    const bDec = f.db.save({ kind: "decision", text: "Beta 接口鉴权使用 Session Cookie" }, { projectId: "proj-b", confirmed: true, source: { type: "manual", ref: "b-dec" } }).item;

    const ctxA = f.makeContext("s-a", f.projectAPath, "继续开发接口");
    const refA = await f.service.reference(ctxA, "继续开发接口");
    expect(refA?.content).toContain(aDec.text);
    expect(refA?.content).toContain(gPref.text);
    expect(refA?.content).toContain(gBg.text);
    expect(refA?.content).toContain("只读偏好/通用背景");
    // 绝不泄露全局情景记忆与项目 B 记忆
    expect(refA?.content).not.toContain(gAttn.text);
    expect(refA?.content).not.toContain(bDec.text);
    expect(refA?.content).not.toContain("Project Beta");

    // 助手 reference() 仅含全局记忆，绝不混入任何项目记忆
    const ctxAssistant = f.makeContext("s-mlin", f.assistantPath, "聊聊今天的安排");
    const refAssistant = await f.service.reference(ctxAssistant, "聊聊今天的安排");
    expect(refAssistant?.content).toContain(gPref.text);
    expect(refAssistant?.content).toContain(gAttn.text);
    expect(refAssistant?.content).not.toContain(aDec.text);
    expect(refAssistant?.content).not.toContain(bDec.text);

    // 项目会话不可写入、更新、归档或遗忘全局语义记忆
    const ctxAMutate = f.makeContext("s-a-mut", f.projectAPath, "请修改并忘记全局偏好");
    await expect(f.service.saveFromAgent(ctxAMutate, { kind: "preference", text: "项目试图覆盖全局" }, "global", "请修改并忘记全局偏好", "explicit")).rejects.toThrow("不能写入全局记忆");
    await expect(f.service.updateFromAgent(ctxAMutate, gPref.key, gPref.revision, { kind: "preference", text: "篡改全局" }, "请修改并忘记全局偏好", "explicit")).rejects.toThrow("不能在项目会话中修改或删除全局记忆");
    await expect(f.service.forgetFromAgent(ctxAMutate, gPref.key, "忘记全局偏好")).rejects.toThrow("不能在项目会话中修改或删除全局记忆");
    expect(f.db.get(gPref.key)?.text).toBe(gPref.text);
  });

  it("后台自动提取严格按来源会话落库：项目会话永不落入全局，助手会话永不落入项目", async () => {
    const f = await createIsolationFixture({ background: true });
    // 模型在项目 A 会话中即使误输出 scope="global"，也会被强制约束在 proj-a
    f.complete.mockImplementationOnce(async (_model: unknown, request: { messages: Array<{ content: string }> }) => {
      const frame = JSON.parse(request.messages[0]!.content) as { conclusions: Array<{ ref: string }> };
      return {
        role: "assistant" as const,
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            items: [{
              sourceRef: frame.conclusions[0]!.ref,
              kind: "decision",
              text: "Alpha 构建产物固定输出到 dist-alpha",
              scope: "global",
              basis: "explicit",
              quote: "Alpha 构建产物固定输出到 dist-alpha",
            }],
          }),
        }],
        stopReason: "stop" as const,
        usage: { input: 50, output: 20, cacheRead: 0, cacheWrite: 0 },
      };
    });
    const ctxA = f.makeContext("bg-a", f.projectAPath, "Alpha 构建产物固定输出到 dist-alpha");
    await f.service.capture(ctxA, "bg-a.jsonl");
    await f.service.pump(true);

    expect(f.db.query({ projectId: "proj-a" }).items.map((i) => i.text)).toEqual(["Alpha 构建产物固定输出到 dist-alpha"]);
    expect(f.db.query({ scope: "global" }).items).toEqual([]);
    expect(f.db.query({ projectId: "proj-b" }).items).toEqual([]);

    // 助手会话后台提取：若模型误输出 scope="project" 应丢弃，输出 scope="global" 才写入全局
    f.complete.mockImplementationOnce(async (_model: unknown, request: { messages: Array<{ content: string }> }) => {
      const frame = JSON.parse(request.messages[0]!.content) as { conclusions: Array<{ ref: string }> };
      return {
        role: "assistant" as const,
        content: [{
          type: "text" as const,
          text: JSON.stringify({
            items: [
              {
                sourceRef: frame.conclusions[0]!.ref,
                kind: "decision",
                text: "不应落库的伪造项目决定",
                scope: "project",
                basis: "explicit",
                quote: "记住我平时习惯用深色主题",
              },
              {
                sourceRef: frame.conclusions[0]!.ref,
                kind: "background",
                text: "用户日常习惯使用深色主题",
                scope: "global",
                basis: "explicit",
                quote: "记住我平时习惯用深色主题",
              },
            ],
          }),
        }],
        stopReason: "stop" as const,
        usage: { input: 50, output: 20, cacheRead: 0, cacheWrite: 0 },
      };
    });
    const ctxAssistant = f.makeContext("bg-mlin", f.assistantPath, "记住我平时习惯用深色主题");
    await f.service.capture(ctxAssistant, "bg-mlin.jsonl");
    await f.service.pump(true);

    expect(f.db.query({ scope: "global" }).items.map((i) => i.text)).toEqual(["用户日常习惯使用深色主题"]);
    expect(f.db.query({ projectId: "proj-a" }).items.map((i) => i.text)).toEqual(["Alpha 构建产物固定输出到 dist-alpha"]);
  });

  it("执行工作区工具（other_sessions）默认严格禁止跨项目列出或读取会话", async () => {
    const f = await createIsolationFixture();
    const otherSessions = await createOtherSessionsTool(f.projectAPath);
    await expect(
      otherSessions.execute("os-1", { action: "list", projectPath: f.projectBPath }, new AbortController().signal, undefined, {} as never),
    ).rejects.toThrow();
  });
});
