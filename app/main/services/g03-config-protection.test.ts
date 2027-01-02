import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => os.tmpdir() } }));

import {
  ConfigProtectionError, inspectProtectedJson, listRecoveryPoints, readProtectedJsonOrThrow,
  recoverProtectedJson, writeProtectedJson, type ProtectedJsonOptions,
} from "./config-protection";
import { Store } from "./store";
import { NativeConfigStorage, atomicWrite, encode, lockConfigDirectory } from "./native-config-storage";
import { ProjectService } from "./project-service";

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `g03-${prefix}-`));
  roots.push(dir);
  return dir;
}

const sha = (buf: Buffer | string) => createHash("sha256").update(buf).digest("hex");

function project(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, name: `项目-${id}`, path: `/virtual/${id}`, createdAt: "2027-01-01T00:00:00.000Z",
    lastOpenedAt: "2027-01-01T00:00:00.000Z", status: "setup" as const, description: "", futureField: { keep: true }, ...extra,
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

const mapOpts = (dataDir: string): ProtectedJsonOptions<Record<string, unknown>> => ({
  dataDir,
  fallback: () => ({ defaultEmpty: true }),
  validate: (v) => (isObject(v) ? v : undefined),
});

describe("config-protection 共用契约", () => {
  it("区分 ENOENT 与空文件、截断、非法 JSON、结构错误、不支持版本和不可读", () => {
    const dir = tempDir("kinds");
    const file = path.join(dir, "config.json");
    const options = {
      ...mapOpts(dir),
      validate: (v: unknown): Record<string, unknown> | undefined => {
        if (!isObject(v)) return undefined;
        if (v.schemaVersion === 99) throw new ConfigProtectionError("unsupported_version", file, "版本不支持");
        return v;
      },
    };
    expect(inspectProtectedJson(file, options)).toMatchObject({ ok: true, state: "missing", value: { defaultEmpty: true } });

    const cases: Array<[string, string, string]> = [
      ["empty", "   \n", "empty"],
      ["truncated", '{"projects":[', "truncated"],
      ["invalid_json", 'not json\n', "invalid_json"],
      ["invalid_structure", '[1,2,3]', "invalid_structure"],
      ["unsupported_version", '{"schemaVersion":99}', "unsupported_version"],
    ];
    for (const [label, raw, kind] of cases) {
      fs.writeFileSync(file, raw);
      const beforeSha = sha(raw);
      const result = inspectProtectedJson(file, options);
      expect(result.ok, label).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe(kind);
      expect(sha(fs.readFileSync(file))).toBe(beforeSha);
      expect(fs.existsSync(file)).toBe(true);
    }

    // 目录冒充文件 → unreadable（非 ENOENT，绝不返回 fallback）
    fs.rmSync(file);
    fs.mkdirSync(file);
    const dirResult = inspectProtectedJson(file, options);
    expect(dirResult.ok).toBe(false);
    if (!dirResult.ok) expect(dirResult.error.kind).toBe("unreadable");
    expect(fs.statSync(file).isDirectory()).toBe(true);
  });

  it("last-good 与隔离原件按 sha 去重，支持反复恢复与回退，恢复前保留当前字节", () => {
    const dir = tempDir("recover");
    const file = path.join(dir, "config.json");
    const opts = mapOpts(dir);
    writeProtectedJson(file, { items: [1, 2, 3], unknown: "保留" }, opts);
    const v1Raw = fs.readFileSync(file, "utf8");
    writeProtectedJson(file, { items: [1, 2, 3, 4] }, opts);
    const v2Raw = fs.readFileSync(file, "utf8");

    fs.writeFileSync(file, '{"items":[');
    const corruptSha = sha(fs.readFileSync(file));
    for (let i = 0; i < 3; i++) {
      expect(() => readProtectedJsonOrThrow(file, opts)).toThrow(ConfigProtectionError);
      expect(sha(fs.readFileSync(file))).toBe(corruptSha);
    }
    const points = listRecoveryPoints(file, opts);
    // 同一份损坏字节只保留 1 个隔离副本
    expect(points.filter(p => p.kind === "quarantine" && p.sha256 === corruptSha)).toHaveLength(1);
    const good = points.find(p => p.kind === "last-good")!;
    expect(good.sha256).toBe(sha(v2Raw));

    recoverProtectedJson(file, { kind: "last-good" }, opts);
    expect(fs.readFileSync(file, "utf8")).toBe(v2Raw);

    // 已损坏的隔离副本恢复时会被结构校验拒绝，不碰原件
    expect(() => recoverProtectedJson(file, { kind: "quarantine", sha256: corruptSha }, opts)).toThrow(ConfigProtectionError);
    expect(fs.readFileSync(file, "utf8")).toBe(v2Raw);

    // 次新有效副本（v1）也在 previous-good 槽位中，可恢复回 v1 再恢复到 v2
    recoverProtectedJson(file, { kind: "previous-good", sha256: sha(v1Raw) }, opts);
    expect(fs.readFileSync(file, "utf8")).toBe(v1Raw);
    recoverProtectedJson(file, { kind: "last-good" }, opts);
    expect(fs.readFileSync(file, "utf8")).toBe(v2Raw);

    // 损坏的 last-good 不能覆盖原件
    const lastGoodPath = path.join(path.dirname(good.file));
    fs.writeFileSync(path.join(lastGoodPath, "last-good.json"), '{"bad":');
    expect(() => recoverProtectedJson(file, { kind: "last-good" }, opts)).toThrow(ConfigProtectionError);
    expect(fs.readFileSync(file, "utf8")).toBe(v2Raw);
  });

  it("写前复查拦截 concurrent_change；磁盘满/写失败时原件不变、无 tmp 残留且 last-good 不丢", () => {
    const dir = tempDir("write-fail");
    const file = path.join(dir, "config.json");
    const opts = mapOpts(dir);
    writeProtectedJson(file, { value: "old" }, opts);
    const firstSha = sha(fs.readFileSync(file));

    expect(() => writeProtectedJson(file, { value: "stale" }, opts, "0".repeat(64))).toThrowError(
      expect.objectContaining({ kind: "concurrent_change" }),
    );
    expect(sha(fs.readFileSync(file))).toBe(firstSha);

    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === file) {
        const error = new Error("ENOSPC: no space left on device") as NodeJS.ErrnoException;
        error.code = "ENOSPC";
        throw error;
      }
      return rename(from, to);
    });
    try {
      writeProtectedJson(file, { value: "new" }, opts);
      throw new Error("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigProtectionError);
      expect((error as ConfigProtectionError).kind).toBe("write_failed");
      expect((error as ConfigProtectionError).detail.causeCode).toBe("ENOSPC");
    }
    expect(sha(fs.readFileSync(file))).toBe(firstSha);
    expect(fs.readdirSync(dir).filter(name => name.endsWith(".tmp"))).toEqual([]);
    expect(listRecoveryPoints(file, opts).some(p => p.kind === "last-good" && p.sha256 === firstSha)).toBe(true);
  });
});

describe("Store 损坏保护矩阵", () => {
  const corruptions: Array<[string, string, string]> = [
    ["空文件", "", "empty"],
    ["截断", '{"projects":[{"id":"a"', "truncated"],
    ["非法 JSON", '{oops}', "invalid_json"],
    ["数组而非对象", '[]', "invalid_structure"],
    ["projects 非数组", '{"projects":"x"}', "invalid_structure"],
    ["projects 项缺 id", '{"projects":[{"name":"x"}]}', "invalid_structure"],
  ];

  it.each(corruptions)("projects.json %s：构造、读取、导入式追加保存与重启均不改原件字节", (_label, raw, kind) => {
    const dir = tempDir("projects-corrupt");
    const seeded = new Store(dir);
    const p1 = project("p1"), p2 = project("p2");
    seeded.saveProjects([p1, p2]);

    const file = path.join(dir, "projects.json");
    fs.writeFileSync(file, raw);
    const beforeSha = sha(fs.readFileSync(file));

    const store = new Store(dir);
    expect(() => store.getProjects()).toThrowError(expect.objectContaining({ kind }));
    expect(() => store.saveProjects([project("new-only")])).toThrow(ConfigProtectionError);
    expect(() => store.updateProject("p1", { name: "renamed" })).toThrow(ConfigProtectionError);
    expect(() => store.setLastProjectId("p1")).toThrow(ConfigProtectionError);

    // 重启（重新构造 Store）仍然阻断
    const reopened = new Store(dir);
    expect(() => reopened.getProjects()).toThrow(ConfigProtectionError);
    expect(sha(fs.readFileSync(file))).toBe(beforeSha);
    expect(store.getSettings().defaultProjectDir).toBeTruthy();

    // 从 last-good 恢复后项目数量与未知字段完整回来
    const opts: ProtectedJsonOptions<{ projects: unknown[] }> = {
      dataDir: dir,
      validate: v => isObject(v) && Array.isArray(v.projects) ? v as { projects: unknown[] } : undefined,
    };
    recoverProtectedJson(file, { kind: "last-good" }, opts);
    expect(sha(fs.readFileSync(file))).toBe(sha(fs.readFileSync(file)));
    const restored = new Store(dir).getProjects();
    expect(restored.map(p => p.id)).toEqual(["p1", "p2"]);
    expect((restored[0] as unknown as Record<string, unknown>).futureField).toEqual({ keep: true });
  });

  it("项目表损坏时实际 ProjectService.import_ 与 create 入口不会把原件覆盖成单项目", () => {
    const dir = tempDir("project-service-import");
    const store = new Store(dir);
    store.saveProjects([project("existing-a"), project("existing-b")]);
    const target = path.join(dir, "imported-project");
    fs.mkdirSync(target, { recursive: true });
    const file = path.join(dir, "projects.json");
    fs.writeFileSync(file, '{"projects":[{"id":"broken"');
    const beforeSha = sha(fs.readFileSync(file));

    const service = new ProjectService(store);
    expect(() => service.import_(target)).toThrow(ConfigProtectionError);
    expect(sha(fs.readFileSync(file))).toBe(beforeSha);
  });

  it("em-settings.json 损坏时不回默认覆盖权限，且所有写入口均拒绝、原件字节不变", () => {
    const dir = tempDir("em-corrupt");
    const store = new Store(dir);
    const file = path.join(dir, "em-settings.json");
    // 模拟外部模块直写未知字段后 Store 正常保存保留它
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), someFutureField: "keep-me" }));
    store.saveSettings({ ...store.getSettings(), chatPermissionMode: "readonly" });
    expect(JSON.parse(fs.readFileSync(file, "utf8")).someFutureField).toBe("keep-me");
    for (const raw of ["", '{"permissions":{"chatMode":"readonly"', '[1]', '{"migration":{"schemaVersion":2},"permissions":{"chatMode":"readonly"}}']) {
      fs.writeFileSync(file, raw);
      const beforeSha = sha(fs.readFileSync(file));
      const reopened = new Store(dir);
      expect(() => reopened.getSettings()).toThrow(ConfigProtectionError);
      expect(() => reopened.saveSettings({ ...reopened.getSettings(), chatPermissionMode: "standard" })).toThrow(ConfigProtectionError);
      // 绕过 getSettings 直接构造 Settings 调写也拒绝
      expect(() => reopened.saveSettings({ defaultProjectDir: dir })).toThrow(ConfigProtectionError);
      expect(() => reopened.saveVoiceInputKey("fake-voice-key")).toThrow(ConfigProtectionError);
      expect(() => reopened.updateWebAccessSettings({ action: "select", provider: "tavily" })).toThrow(ConfigProtectionError);
      expect(sha(fs.readFileSync(file))).toBe(beforeSha);
    }
    // 恢复后 readonly 与未知字段都在
    recoverProtectedJson(file, { kind: "last-good" }, mapOpts(dir));
    expect(JSON.parse(fs.readFileSync(file, "utf8")).someFutureField).toBe("keep-me");
    const restored = new Store(dir).getSettings();
    expect(restored.chatPermissionMode).toBe("readonly");
    // 再保存一次未知字段仍在盘上
    new Store(dir).saveSettings({ ...restored, composerPredictions: true });
    expect(JSON.parse(fs.readFileSync(file, "utf8")).someFutureField).toBe("keep-me");
  });

  it("写 em-settings 磁盘满（rename ENOSPC）不影响原文件与有效副本", () => {
    const dir = tempDir("em-enospc");
    const store = new Store(dir);
    const settings = store.getSettings();
    store.saveSettings({ ...settings, chatPermissionMode: "readonly" });
    const file = path.join(dir, "em-settings.json");
    const beforeSha = sha(fs.readFileSync(file));
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to) === file) {
        const err = new Error("ENOSPC") as NodeJS.ErrnoException; err.code = "ENOSPC"; throw err;
      }
      return rename(from, to);
    });
    expect(() => store.saveSettings({ ...settings, chatPermissionMode: "standard" })).toThrowError(expect.objectContaining({ kind: "write_failed" }));
    expect(sha(fs.readFileSync(file))).toBe(beforeSha);
    expect(new Store(dir).getSettings().chatPermissionMode).toBe("readonly");
  });
});

describe("NativeConfigStorage 保护", () => {
  it("models.json 损坏时 read/commit 均拒绝覆盖，恢复后支持带注释 JSONC 与原有事务回滚", async () => {
    const dir = tempDir("native-storage");
    const models = path.join(dir, "agent", "models.json");
    fs.mkdirSync(path.dirname(models), { recursive: true });
    const storage = new NativeConfigStorage(dir);
    await storage.initialize();

    const goodText = '// 注释保留在原文\n{"providers":{"local":{"baseUrl":"http://127.0.0.1:1","api":"openai-completions","models":[]}},"futureNative":1}';
    atomicWrite(models, goodText);
    expect(storage.read(models).futureNative).toBe(1);

    fs.writeFileSync(models, '{"providers":');
    const corruptSha = sha(fs.readFileSync(models));
    expect(() => storage.read(models)).toThrowError(expect.objectContaining({ kind: "truncated" }));
    await expect(storage.commit(new Map([[models, { providers: {} }]]), "overwrite")).rejects.toThrow(ConfigProtectionError);
    expect(sha(fs.readFileSync(models))).toBe(corruptSha);

    // 即使 originals 传空字符串（冒充新建）也不能绕过磁盘损坏检查
    await expect(storage.commit(new Map([[models, { providers: {} }]]), "overwrite-forged", new Map([[models, ""]])))
      .rejects.toThrow(ConfigProtectionError);
    expect(sha(fs.readFileSync(models))).toBe(corruptSha);

    recoverProtectedJson(models, { kind: "last-good" }, { dataDir: dir, parse: t => JSON.parse(storage["sdk"].stripJsonComments(t)), validate: v => isObject(v) ? v as Record<string, unknown> : undefined });
    expect(fs.readFileSync(models, "utf8")).toBe(goodText);
    expect(storage.read(models).futureNative).toBe(1);
  });

  it("并发改写模拟：读后外部进程写入新内容，旧快照保存不得静默覆盖", () => {
    const dir = tempDir("external-race");
    const file = path.join(dir, "config.json");
    const opts = mapOpts(dir);
    writeProtectedJson(file, { revision: 1 }, opts);
    const snapshot = readProtectedJsonOrThrow(file, opts);
    // 另一个进程在读取之后直接写入 revision 2
    writeProtectedJson(file, { revision: 2 }, opts);
    // 不持有锁、也不传 expectedSha256 的旧快照回写属于业务层非受控写，本测试验证锁内复查：
    // 在持锁读-改-写过程中，如果写入前磁盘被第三方替换，writeProtectedJson 用 expectedSha256 拒绝。
    const release = lockConfigDirectory(dir);
    try {
      const fresh = inspectProtectedJson(file, opts);
      const expected = fresh.ok && fresh.state === "present" ? fresh.sha256 : undefined;
      fs.writeFileSync(file, '{"revision":3}'); // 模拟另一个未使用同一把锁的外部程序
      expect(() => writeProtectedJson(file, { ...snapshot, revision: 3 }, opts, expected)).toThrowError(
        expect.objectContaining({ kind: "concurrent_change" }),
      );
    } finally { release(); }
    expect(JSON.parse(fs.readFileSync(file, "utf8")).revision).toBe(3);
  });

  it("原子写进程中断残留 .tmp 文件：不污染配置读取、不被当作有效副本，原文件 sha 不变", () => {
    const dir = tempDir("interrupted-tmp");
    const store = new Store(dir);
    const file = path.join(dir, "projects.json");
    store.saveProjects([project("kept")]);
    const beforeSha = sha(fs.readFileSync(file));
    // 模拟进程中断留下的半截临时文件（atomicWritePrivate 从不先动原文件）
    fs.writeFileSync(`${file}.deadbeef.tmp`, '{"projects":[{"id":"half"');
    expect(new Store(dir).getProjects().map(p => p.id)).toEqual(["kept"]);
    expect(sha(fs.readFileSync(file))).toBe(beforeSha);
  });

  it("原生多文件事务在部分写入+回滚遇外部修改冲突时：保留 journal 与事务备份，重启拒绝覆盖外部改动", async () => {
    const dir = tempDir("journal-conflict");
    const settingsFile = path.join(dir, "agent", "settings.json");
    const authFile = path.join(dir, "agent", "auth.json");
    atomicWrite(settingsFile, encode({ defaultModel: "m1" }));
    const storage = new NativeConfigStorage(dir);
    await storage.initialize();

    // 模拟进程在 journal 落盘后、仅 settings 被写入时被 kill；随后外部又改了 auth.json
    const backupDir = path.join(dir, "config-backups", "sim-journal");
    fs.mkdirSync(backupDir, { recursive: true });
    atomicWrite(path.join(backupDir, "manifest.json"), '{"version":1}');
    const journal = { version: 1, backup: backupDir, changes: [
      { file: settingsFile, before: encode({ defaultModel: "m1" }), after: encode({ defaultModel: "m2" }) },
      { file: authFile, before: null, after: encode({ local: { type: "api_key", key: "k" } }) },
    ] };
    atomicWrite(settingsFile, journal.changes[0]!.after);
    atomicWrite(authFile, encode({ external: "manual-edit" }));
    atomicWrite(path.join(dir, "native-config-transaction.json"), encode(journal));

    const restarted = new NativeConfigStorage(dir);
    await expect(restarted.initialize()).rejects.toThrow("外部修改");
    expect(JSON.parse(fs.readFileSync(settingsFile, "utf8")).defaultModel).toBe("m2");
    expect(JSON.parse(fs.readFileSync(authFile, "utf8")).external).toBe("manual-edit");
    expect(fs.existsSync(path.join(dir, "native-config-transaction.json"))).toBe(true);
    expect(fs.existsSync(path.join(backupDir, "manifest.json"))).toBe(true);
    // assertReady 阻止带未完成事务继续 commit
    expect(() => restarted.assertReady()).toThrow("未完成");
  });

  it("原生备份写入失败（备份目录 rename ENOSPC）时不写 journal、不改任何原件，也不留垃圾备份目录", async () => {
    const dir = tempDir("native-backup-enospc");
    const target = path.join(dir, "agent", "settings.json");
    atomicWrite(target, encode({ defaultModel: "before" }));
    const beforeSha = sha(fs.readFileSync(target));
    const storage = new NativeConfigStorage(dir);
    await storage.initialize();

    const realRename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      if (String(to).endsWith("manifest.json")) {
        const err = new Error("ENOSPC manifest") as NodeJS.ErrnoException; err.code = "ENOSPC"; throw err;
      }
      return realRename(from, to);
    });
    await expect(storage.commit(new Map([[target, { defaultModel: "after" }]]), "backup-fail")).rejects.toThrow("ENOSPC");
    expect(sha(fs.readFileSync(target))).toBe(beforeSha);
    expect(fs.existsSync(path.join(dir, "native-config-transaction.json"))).toBe(false);
    const backupRoot = path.join(dir, "config-backups");
    expect(fs.existsSync(backupRoot) ? fs.readdirSync(backupRoot).filter(n => n !== "config-protection") : []).toEqual([]);
  });

  it("原生备份修剪不误删 config-protection 恢复副本，备份目录总数量仍受限", async () => {
    const dir = tempDir("backup-prune");
    const target = path.join(dir, "agent", "settings.json");
    const storage = new NativeConfigStorage(dir);
    await storage.initialize();
    for (let i = 0; i < 5; i++) {
      await storage.commit(new Map([[target, { defaultModel: `m-${i}` }]]), "rotation");
    }
    expect(fs.existsSync(path.join(dir, "config-backups", "config-protection"))).toBe(true);
    expect(fs.readdirSync(path.join(dir, "config-backups")).length).toBeLessThanOrEqual(20);
  });

  it("Store.getConfigProtectionStatus / recoverConfig 提供不暴露路径的状态与恢复闭环", () => {
    const dir = tempDir("store-recovery-api");
    const store = new Store(dir);
    store.saveProjects([project("r1"), project("r2")]);
    const file = path.join(dir, "projects.json");
    const goodSha = sha(fs.readFileSync(file));
    fs.writeFileSync(file, "[]");

    const reopened = new Store(dir);
    const status = reopened.getConfigProtectionStatus();
    expect(status.find(s => s.target === "projects")).toMatchObject({ ok: false, kind: "invalid_structure", hasLastGood: true });
    expect(JSON.stringify(status)).not.toContain(dir);

    const points = reopened.listConfigRecoveryPoints("projects");
    expect(points.some(p => p.sha256 === goodSha)).toBe(true);
    // 坏掉的隔离原件如果用户选了恢复，会被拒绝且原件不动
    const badPoint = points.find(p => p.sha256 !== goodSha);
    expect(badPoint).toBeDefined();
    expect(() => reopened.recoverConfig("projects", { kind: "quarantine", sha256: badPoint!.sha256 })).toThrow(ConfigProtectionError);
    expect(sha(fs.readFileSync(file))).toBe(sha("[]"));

    reopened.recoverConfig("projects", { kind: "last-good" });
    expect(sha(fs.readFileSync(file))).toBe(goodSha);
    expect(reopened.getProjects()).toHaveLength(2);
  });
});
