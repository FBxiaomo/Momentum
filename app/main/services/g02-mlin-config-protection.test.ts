import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMlinConfigPath, MlinService } from "./mlin-service";
import { listRecoveryPoints, recoverProtectedJson, ConfigProtectionError } from "./config-protection";

const root = path.join(__dirname, "../../../../temp/rc110-wechat-notice-evidence/g02-config");
let home = "";
let previousHome: string | undefined;

const digest = (file: string) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const validConfig = () => ({
  name: "保护测试", persona: "p", rules: "r", primarySessionId: "primary-a", unknownTop: { keep: true },
  schedules: [{
    id: "schedule-a", title: "title", prompt: "prompt", kind: "interval", intervalMinutes: 60, enabled: true, notifyWechat: false, createdAt: 1,
    unknownSchedule: ["keep"],
  }],
});

beforeEach(() => {
  fs.mkdirSync(root, { recursive: true });
  home = fs.mkdtempSync(path.join(root, "home-"));
  previousHome = process.env.MOMENTUM_HOME;
  process.env.MOMENTUM_HOME = home;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  if (previousHome === undefined) delete process.env.MOMENTUM_HOME;
  else process.env.MOMENTUM_HOME = previousHome;
  fs.rmSync(home, { recursive: true, force: true });
});

function readStatus(service: MlinService) {
  return service.getStatus();
}

describe("G02 接入 G03：Mlin 配置损坏保护", () => {
  it("空文件、截断、结构错误和损坏计划/绑定均保留原件并阻断所有写入口", async () => {
    const cases: Array<{ name: string; raw: string; kind: string; code: string }> = [
      { name: "empty", raw: " \n", kind: "empty", code: "CONFIG_EMPTY" },
      { name: "truncated", raw: "{\"schedules\":[", kind: "truncated", code: "CONFIG_TRUNCATED" },
      { name: "structure-array", raw: "[]", kind: "invalid_structure", code: "CONFIG_INVALID_STRUCTURE" },
      { name: "structure-schedules", raw: "{\"schedules\":{}}", kind: "invalid_structure", code: "CONFIG_INVALID_STRUCTURE" },
      { name: "bad-plan", raw: JSON.stringify({ schedules: [{ id: "broken" }] }), kind: "invalid_structure", code: "CONFIG_INVALID_STRUCTURE" },
      { name: "bad-target", raw: JSON.stringify({ schedules: [{ id: "s", title: "t", prompt: "p", target: { sessionId: "../bad" } }] }), kind: "invalid_structure", code: "CONFIG_INVALID_STRUCTURE" },
      { name: "bad-binding", raw: JSON.stringify({ schedules: [{ id: "s", title: "t", prompt: "p", notifyWechat: true, wechatNotify: { targetKey: "raw-contact", content: "summary" } }] }), kind: "invalid_structure", code: "CONFIG_INVALID_STRUCTURE" },
    ];
    for (const item of cases) {
      const file = getMlinConfigPath();
      fs.writeFileSync(file, item.raw, "utf8");
      const before = digest(file);
      const service = new MlinService({ executeScheduledPrompt: async () => "never" });
      const status = readStatus(service);
      expect(status.configError, item.name).toMatchObject({ kind: item.kind, code: item.code, fileName: "mlin-config.json", hasLastGood: false });
      expect(JSON.stringify(status.configError)).not.toContain(home);
      expect(() => service.updateConfig({ name: "overwrite" }), item.name).toThrow(ConfigProtectionError);
      expect(() => service.setPrimarySessionId("session-new"), item.name).toThrow(ConfigProtectionError);
      expect(() => service.updateConfig({ name: "overwrite" }), item.name).toThrow();
      expect(() => service.addSchedule({ title: "t", prompt: "p", kind: "interval", enabled: true, notifyWechat: false }), item.name).toThrow(ConfigProtectionError);
      expect(() => service.updateSchedule("s", { notifyWechat: false }), item.name).toThrow(ConfigProtectionError);
      expect(() => service.removeSchedule("s"), item.name).toThrow(ConfigProtectionError);
      await expect(service.runScheduleNow("s"), item.name).rejects.toBeInstanceOf(ConfigProtectionError);
      expect(digest(file), item.name).toBe(before);
    }
  });

  it("旧版 molin-config.json 合法读取、首次保存写新文件且保留旧原件；损坏旧文件不创建新文件", () => {
    const legacy = path.join(home, "molin-config.json");
    const oldData = { name: "旧版", persona: "old p", rules: "old r", primarySessionId: "legacy-primary", oldUnknown: "keep", schedules: [{ id: "s-old", title: "旧计划", prompt: "旧指令", kind: "daily", dailyTime: "09:00", enabled: true, notifyWechat: true, createdAt: 1, legacyScheduleUnknown: 7 }] };
    fs.writeFileSync(legacy, JSON.stringify(oldData), "utf8");
    const beforeLegacy = digest(legacy);
    const service = new MlinService();
    expect(service.getStatus().configError).toBeUndefined();
    expect(service.getConfig().name).toBe("旧版");
    expect(service.getConfig().schedules[0]).toMatchObject({ id: "s-old", notifyWechat: true, legacyScheduleUnknown: 7 });
    expect(fs.existsSync(getMlinConfigPath())).toBe(false);
    service.updateConfig({ name: "新名称" });
    expect(digest(legacy)).toBe(beforeLegacy);
    expect(fs.existsSync(getMlinConfigPath())).toBe(true);
    const moved = JSON.parse(fs.readFileSync(getMlinConfigPath(), "utf8")) as Record<string, unknown>;
    expect(moved).toMatchObject({ name: "新名称", primarySessionId: "legacy-primary", oldUnknown: "keep" });
    expect((moved.schedules as Array<Record<string, unknown>>)[0]).toMatchObject({ id: "s-old", legacyScheduleUnknown: 7 });
    expect(new MlinService().getConfig().name).toBe("新名称");
    fs.rmSync(getMlinConfigPath());
    fs.writeFileSync(legacy, "{\"name\":\"旧版\",", "utf8");
    const corruptLegacyBefore = digest(legacy);
    const corrupt = new MlinService();
    expect(corrupt.getStatus().configError).toMatchObject({ kind: "truncated", fileName: "molin-config.json" });
    expect(() => corrupt.setPrimarySessionId("session-new")).toThrow(ConfigProtectionError);
    expect(fs.existsSync(getMlinConfigPath())).toBe(false);
    expect(digest(legacy)).toBe(corruptLegacyBefore);
  });

  it("写盘失败不破坏原文件与最近有效副本，内存回滚且不遗留临时文件", () => {
    const file = getMlinConfigPath();
    fs.writeFileSync(file, JSON.stringify(validConfig()), "utf8");
    const before = digest(file);
    const service = new MlinService();
    expect(service.getStatus().configError).toBeUndefined();
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw Object.assign(new Error("disk full"), { code: "ENOSPC" }); });
    try {
      expect(() => service.updateConfig({ name: "不应该保存" })).toThrow();
    } finally {
      rename.mockRestore();
    }
    expect(digest(file)).toBe(before);
    expect(service.getConfig().name).toBe("保护测试");
    expect(fs.readdirSync(home).filter(name => name.endsWith(".tmp") || name.includes("tmp"))).toEqual([]);
    const recovery = listRecoveryPoints(file, { dataDir: home, validate: value => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined });
    expect(recovery.some(point => point.kind === "last-good")).toBe(true);
  });

  it("读后被其他进程改写时拒绝覆盖；损坏后显式恢复 last-good 可再次保存", () => {
    const file = getMlinConfigPath();
    fs.writeFileSync(file, JSON.stringify(validConfig()), "utf8");
    const service = new MlinService();
    const external = { ...validConfig(), name: "其他进程写入", persona: "external" };
    fs.writeFileSync(file, JSON.stringify(external), "utf8");
    let error: unknown;
    try { service.updateConfig({ name: "旧快照覆盖" }); } catch (caught) { error = caught; }
    expect(error).toBeInstanceOf(ConfigProtectionError);
    expect((error as ConfigProtectionError).kind).toBe("concurrent_change");
    expect(JSON.parse(fs.readFileSync(file, "utf8")).name).toBe("其他进程写入");
    expect(service.getConfig().name).toBe("其他进程写入");
    // 新实例读取合法外部内容后形成新的有效副本；注入损坏并验证恢复，不覆盖损坏原件。
    const validCurrent = new MlinService();
    expect(validCurrent.getStatus().configError).toBeUndefined();
    fs.writeFileSync(file, "{\"schedules\":[", "utf8");
    const corruptedBytes = fs.readFileSync(file);
    const broken = new MlinService();
    expect(broken.getStatus().configError).toMatchObject({ kind: "truncated", hasLastGood: true });
    expect(fs.readFileSync(file).equals(corruptedBytes)).toBe(true);
    const opts = { dataDir: home, validate: (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined };
    const points = listRecoveryPoints(file, opts);
    expect(JSON.stringify(points)).not.toContain(home);
    for (const point of structuredClone(points)) expect(point).not.toHaveProperty("file");
    recoverProtectedJson(file, { kind: "last-good" }, opts);
    const recovered = new MlinService();
    expect(recovered.getStatus().configError).toBeUndefined();
    expect(recovered.getConfig().name).toBe("其他进程写入");
    recovered.updateConfig({ name: "恢复后可保存" });
    expect(new MlinService().getConfig().name).toBe("恢复后可保存");
  });
});
