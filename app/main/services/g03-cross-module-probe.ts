import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

/**
 * 跨模块黑盒探针入口：由 g03-cross-module-recovery.test.ts 经 esbuild 打包成单文件，
 * 子进程携带独立 MOMENTUM_HOME 运行。统一返回 blocked / unchanged 等字段，避免把异常文本当日志噪音。
 */
export async function runProbe(target: string, home: string, action: "inject-and-read" | "inject-and-write"): Promise<Record<string, unknown>> {
  const sha = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

  if (target === "session-meta") {
    // 按 G01 测试夹具写真实 v3 header JSONL 到 SDK 会话目录，确保归属检查可通过。
    const { primeSessionManagerClass, getPiSessionDir } = await import("./pi-session-dir");
    const { togglePin } = await import("./session-service");
    await primeSessionManagerClass();
    const projectDir = path.join(home, "project-a");
    fs.mkdirSync(projectDir, { recursive: true });
    const sidA = "g03sessA0000000000000000000001";
    const sidB = "g03sessB0000000000000000000001";
    const sessionDir = getPiSessionDir(projectDir);
    const stamp = "2027-01-01T00:00:00.000Z";
    for (const sid of [sidA, sidB]) {
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(path.join(sessionDir, `${sid}.jsonl`), [
        JSON.stringify({ type: "session", version: 3, id: sid, cwd: projectDir, timestamp: stamp }),
        JSON.stringify({ type: "message", id: "m", parentId: null, timestamp: stamp, message: { role: "user", content: "hello" } }),
      ].join("\n") + "\n");
    }
    const file = path.join(home, "pinned-sessions.json");
    togglePin(sidA);
    fs.writeFileSync(file, '{"broken":');
    const before = sha(file);
    const op = action === "inject-and-read" ? () => togglePin(sidA) : () => togglePin(sidB);
    try {
      op();
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      return { blocked: false, unchanged: sha(file) === before, overwroteOldRecord: !(sidA in parsed) };
    } catch { return { blocked: true, unchanged: sha(file) === before }; }
  }

  if (target === "mlin") {
    const { MlinService } = await import("./mlin-service");
    const file = path.join(home, "mlin-config.json");
    const initial = { name: "原助理", persona: "自定义人格", rules: "护栏", primarySessionId: "sess-orig", schedules: [{ id: "s1", title: "重要提醒", prompt: "别丢我", kind: "daily", dailyTime: "09:00", enabled: true, createdAt: 1700000000000 }], futureMlinField: "keep" };
    fs.writeFileSync(file, JSON.stringify(initial));
    fs.writeFileSync(file, '{"name":"broken","schedules":[{"id":"s1",');
    const before = sha(file);
    if (action === "inject-and-read") {
      try {
        const service = new MlinService();
        // configError 字段由 G02 的 shared/mlin.ts 提供；纯 G03 分支下不静态依赖该类型字段。
        const diag = (service.getStatus() as { configError?: unknown }).configError;
        return { blocked: Boolean(diag), unchanged: sha(file) === before, configName: service.getConfig().name, originalName: initial.name, keptCustomSchedule: service.getConfig().schedules.some(s => s.id === "s1") };
      } catch { return { blocked: true, unchanged: sha(file) === before }; }
    }
    try {
      const service = new MlinService();
      service.updateConfig({ name: "新名字" });
      const disk = JSON.parse(fs.readFileSync(file, "utf8"));
      const kept = Array.isArray(disk.schedules) && disk.schedules.some((s: { id?: string }) => s.id === "s1");
      return { blocked: false, unchanged: sha(file) === before, keptCustomSchedule: kept, futureFieldKept: disk.futureMlinField === "keep" };
    } catch { return { blocked: true, unchanged: sha(file) === before }; }
  }

  if (target === "session-cache") {
    const { writeCache, readCache } = await import("./session-cache");
    const { normalizePermissionMode } = await import("./permission/execution-context");
    const { AgentPermissionService } = await import("./permission/agent-permission-service");
    const sid = "g03permtest0000000000000000000001";
    const file = path.join(home, "session-cache", `${sid}.json`);
    writeCache(sid, { permissionMode: "readonly", contextUsage: 0 });
    fs.writeFileSync(file, '{"permissionMode":"readonly",');
    const before = sha(file);
    if (action === "inject-and-read") {
      try {
        const cached = readCache(sid);
        const mode = normalizePermissionMode(cached?.permissionMode);
        const tool = new AgentPermissionService().createCanUseTool(sid, path.join(home, "project"));
        const decision = await tool("bash", { command: "echo probe" }, { signal: new AbortController().signal, toolUseID: "t1" });
        return { blocked: false, permissionMode: mode, bashAllowed: decision.behavior === "allow", unchanged: sha(file) === before };
      } catch { return { blocked: true, permissionMode: "blocked", bashAllowed: false, unchanged: sha(file) === before }; }
    }
    try {
      writeCache(sid, { model: "other-model" });
      return { blocked: false, permissionMode: readCache(sid)?.permissionMode, unchanged: sha(file) === before };
    } catch { return { blocked: true, permissionMode: "blocked", unchanged: sha(file) === before }; }
  }

  throw new Error(`未知探针目标: ${target}`);
}
