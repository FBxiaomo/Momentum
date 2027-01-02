import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  MLIN_COORDINATION_TOOLS,
  MLIN_FORBIDDEN_TOOLS,
  MLIN_P3_CLOSED_TOOLS,
  MlinCoordinationProjection,
  MlinCoordinationStore,
  createMlinCoordinationToolset,
  createMlinGrantWithPolicy,
  createMlinIsolatedCanUseTool,
  evaluateMlinToolAccess,
  hasBarePathValue,
  hasForgedMlinParams,
  isMlinToolAllowed,
  makeProjectRef,
} from "../index";

const tempDirs: string[] = [];

function createTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mlin-toolset-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Mlin 隔离工具集与 P2 白名单边界", () => {
  it("仅注册 7 个窄白名单工具，彻底剔除 coding/shell/computer/MCP/跨会话工具", async () => {
    const tools = await createMlinCoordinationToolset({
      getPrincipal: () => ({ kind: "desktop-tab" }),
    });
    const names = tools.map(tool => tool.name);
    expect(names).toEqual([...MLIN_COORDINATION_TOOLS]);
    expect(names).toHaveLength(7);

    for (const forbidden of MLIN_FORBIDDEN_TOOLS) {
      expect(names).not.toContain(forbidden);
      expect(isMlinToolAllowed(forbidden)).toBe(false);
    }
    expect(isMlinToolAllowed("mcp__filesystem__read_file")).toBe(false);
    expect(isMlinToolAllowed("mlin_projects ")).toBe(false);
    expect(isMlinToolAllowed("MLIN_PROJECTS")).toBe(false);
  });

  it("P3 写/设置类工具硬关闭；无授权只读工具拒绝；状态查询仅返回脱敏摘要", async () => {
    const home = createTempHome();
    const store = new MlinCoordinationStore({ dbFile: path.join(home, "mlin-coordination.sqlite") });
    try {
      const tools = await createMlinCoordinationToolset({
        getPrincipal: () => ({ kind: "desktop-tab" }),
        store,
      });
      const byName = new Map(tools.map(t => [t.name, t]));

      for (const toolName of MLIN_P3_CLOSED_TOOLS) {
        const result = await byName.get(toolName)!.execute(
          "call-p3",
          {},
          new AbortController().signal,
          () => {},
          undefined as never,
        );
        expect(result.details).toEqual({
          available: false,
          outcome: "unavailable",
          reasonCode: "p3_not_enabled",
        });
      }

      for (const toolName of ["mlin_projects", "mlin_sessions", "mlin_progress", "mlin_excerpt"] as const) {
        const result = await byName.get(toolName)!.execute(
          "call-ro",
          {},
          new AbortController().signal,
          () => {},
          undefined as never,
        );
        expect(result.details).toMatchObject({
          outcome: "denied",
          reasonCode: "scope_denied",
        });
      }

      const statusResult = await byName.get("mlin_operation_status")!.execute(
        "call-status",
        {},
        new AbortController().signal,
        () => {},
        undefined as never,
      );
      expect(statusResult.details).toEqual({
        available: true,
        outcome: "allowed",
        reasonCode: "ok",
        data: {
          phase: "p2-readonly",
          writeAvailable: false,
          generation: 1,
          activeGrantCount: 0,
        },
      });
    } finally {
      store.close();
    }
  });

  it("拦截伪造提权参数、命令参数、路径参数、原型污染键与裸路径值", () => {
    const maliciousPayloads: unknown[] = [
      { grant: true },
      { nested: { approve: "yes" } },
      { setPermission: "full" },
      { permissionMode: "full" },
      { command: "whoami" },
      { shell: "pwsh" },
      { file_path: "C:\\Windows\\System32\\cmd.exe" },
      { sessionFile: "/home/user/.momentum/sessions/other.jsonl" },
      { mcp__server: true },
      JSON.parse('{"__proto__":{"polluted":true}}'),
      { principal: "desktop-window" },
    ];
    for (const payload of maliciousPayloads) {
      expect(hasForgedMlinParams(payload)).toBe(true);
      const decision = evaluateMlinToolAccess({
        principal: { kind: "desktop-tab" },
        toolName: "mlin_sessions",
        params: payload,
      });
      expect(decision).toMatchObject({
        allowed: false,
        outcome: "denied",
        reasonCode: "forged_param",
      });
    }

    const barePaths = [
      "C:\\Users\\demo\\project",
      "D:/My_Mods/Momentum",
      "/Users/demo/project",
      "\\\\server\\share\\file",
      "../secret",
      "~/notes",
      "abc.jsonl",
      "foo/bar/baz",
    ];
    for (const value of barePaths) {
      expect(hasBarePathValue({ query: value })).toBe(true);
      expect(evaluateMlinToolAccess({
        principal: { kind: "desktop-tab" },
        toolName: "mlin_projects",
        params: { query: value },
      })).toMatchObject({
        allowed: false,
        outcome: "denied",
        reasonCode: "bare_path_denied",
      });
    }

    // 合法结构化引用与自然中文查询不得被误伤
    expect(hasForgedMlinParams({ projectRef: makeProjectRef("proj-1") })).toBe(false);
    expect(hasBarePathValue({ query: "声墨", mode: "summary" })).toBe(false);
  });

  it("createMlinIsolatedCanUseTool 拒绝非白名单/P3/无授权，仅放行已授权 P2 只读调用", async () => {
    const home = createTempHome();
    const store = new MlinCoordinationStore({ dbFile: path.join(home, "mlin-coordination.sqlite") });
    const projection = new MlinCoordinationProjection({ getProjects: () => [] });
    const projectRef = makeProjectRef("proj-allow");
    try {
      const canUseTool = createMlinIsolatedCanUseTool({
        getPrincipal: () => ({ kind: "desktop-tab" }),
        store,
        projection,
      });
      const opts = { signal: new AbortController().signal, toolUseID: "t-1" };

      for (const forbidden of ["bash", "powershell", "read", "write", "edit", "other_sessions", "memory", "mcp__x__y", "grant", "approve", "setPermission"]) {
        expect((await canUseTool(forbidden, {}, opts)).behavior).toBe("deny");
      }
      for (const p3Tool of MLIN_P3_CLOSED_TOOLS) {
        expect((await canUseTool(p3Tool, {}, opts)).behavior).toBe("deny");
      }
      expect((await canUseTool("mlin_sessions", { projectRef }, opts)).behavior).toBe("deny");

      createMlinGrantWithPolicy({
        store,
        principal: { kind: "desktop-window" },
        input: {
          capability: "sessions",
          principalKind: "desktop-tab",
          projectRef,
          includeArchived: false,
          includeTitles: false,
          maxMessages: 4,
          maxChars: 2000,
          ttlMinutes: 15,
        },
      });
      expect((await canUseTool("mlin_sessions", { projectRef }, opts)).behavior).toBe("allow");
      expect((await canUseTool("mlin_progress", { projectRef, sessionRef: "ses_0123456789ab" }, opts)).behavior).toBe("deny");
    } finally {
      store.close();
    }
  });
});
