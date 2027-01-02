import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

/** 配置读取/写入失败的细分原因，供 Store 与 G01/G02/G04 统一判别。 */
export type ConfigFailureKind =
  | "unreadable"
  | "empty"
  | "truncated"
  | "invalid_json"
  | "invalid_structure"
  | "unsupported_version"
  | "concurrent_change"
  | "write_failed";

export type ConfigProtectionErrorCode =
  | "CONFIG_UNREADABLE"
  | "CONFIG_EMPTY"
  | "CONFIG_TRUNCATED"
  | "CONFIG_INVALID_JSON"
  | "CONFIG_INVALID_STRUCTURE"
  | "CONFIG_UNSUPPORTED_VERSION"
  | "CONFIG_CONCURRENT_CHANGE"
  | "CONFIG_WRITE_FAILED";

const CODE_BY_KIND: Record<ConfigFailureKind, ConfigProtectionErrorCode> = {
  unreadable: "CONFIG_UNREADABLE",
  empty: "CONFIG_EMPTY",
  truncated: "CONFIG_TRUNCATED",
  invalid_json: "CONFIG_INVALID_JSON",
  invalid_structure: "CONFIG_INVALID_STRUCTURE",
  unsupported_version: "CONFIG_UNSUPPORTED_VERSION",
  concurrent_change: "CONFIG_CONCURRENT_CHANGE",
  write_failed: "CONFIG_WRITE_FAILED",
};

export class ConfigProtectionError extends Error {
  readonly code: ConfigProtectionErrorCode;
  constructor(
    readonly kind: ConfigFailureKind,
    readonly filePath: string,
    message: string,
    readonly detail: { causeCode?: string; sha256?: string; quarantinePath?: string; hasLastGood?: boolean } = {},
  ) {
    super(`${message}：${path.basename(filePath)}`);
    this.name = "ConfigProtectionError";
    this.code = CODE_BY_KIND[kind];
  }

  /** 可安全写日志或传给界面的脱敏诊断，不含绝对路径与文件内容。 */
  toDiagnostic(): { code: ConfigProtectionErrorCode; kind: ConfigFailureKind; fileName: string; causeCode?: string; sha256?: string; hasLastGood: boolean } {
    return {
      code: this.code,
      kind: this.kind,
      fileName: path.basename(this.filePath),
      ...(this.detail.causeCode ? { causeCode: this.detail.causeCode } : {}),
      ...(this.detail.sha256 ? { sha256: this.detail.sha256 } : {}),
      hasLastGood: this.detail.hasLastGood === true,
    };
  }
}

export function isConfigProtectionError(error: unknown): error is ConfigProtectionError {
  return error instanceof ConfigProtectionError || (error instanceof Error && error.name === "ConfigProtectionError" && typeof (error as { code?: unknown }).code === "string");
}

export interface ProtectedJsonOptions<T> {
  /** 校验解析结果；不合法返回 undefined（或抛 unsupported_version 的 ConfigProtectionError）。须保留未知字段。 */
  validate: (value: unknown) => T | undefined;
  /** 仅文件不存在（ENOENT）时使用的初装默认值；其他失败严禁回退此值。 */
  fallback?: () => T;
  /** 默认解析 UTF-8（去 BOM）JSON；支持注释的原生配置可传 stripJsonComments 包装。 */
  parse?: (raw: string) => unknown;
  /** 序列化输出，默认 2 空格缩进。 */
  serialize?: (value: NoInfer<T>) => string;
  /** 数据根目录，恢复副本落在 `<dataDir>/config-backups/config-protection/`（已纳入凭据写保护）。 */
  dataDir?: string;
  /** 单文件隔离副本保留上限，默认 5。 */
  maxQuarantine?: number;
}

export type ProtectedReadResult<T> =
  | { ok: true; state: "present"; value: T; raw: string; sha256: string }
  | { ok: true; state: "missing"; value: T | undefined }
  | { ok: false; state: "error"; error: ConfigProtectionError };

export interface RecoveryPoint {
  kind: "last-good" | "previous-good" | "quarantine";
  /** 恢复时传入此 sha256；不对外暴露绝对路径。 */
  sha256: string;
  size: number;
  mtimeMs: number;
  file: string;
}

function sha256Of(buf: Buffer | string): string {
  return createHash("sha256").update(buf).digest("hex");
}

function rootFor(filePath: string, options: { dataDir?: string }): string {
  const dataDir = options.dataDir ?? path.dirname(filePath);
  const key = sha256Of(path.resolve(filePath)).slice(0, 16);
  return path.join(dataDir, "config-backups", "config-protection", key);
}

function lastGoodFile(filePath: string, options: { dataDir?: string }): string {
  return path.join(rootFor(filePath, options), "last-good.json");
}

function atomicWritePrivate(file: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = fs.openSync(temp, "wx", 0o600);
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

function readBytesOrNull(file: string): Buffer | null {
  try { return fs.readFileSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function rememberLastGood(filePath: string, raw: Buffer, options: { dataDir?: string }): void {
  const sha = sha256Of(raw);
  const target = lastGoodFile(filePath, options);
  try {
    const existing = readBytesOrNull(target);
    if (existing && sha256Of(existing) !== sha) {
      // 上一份有效内容也留档（previous-good 槽位），最多滚动保留 3 份，供恢复到次新有效版本。
      const prevDir = path.join(rootFor(filePath, options), "previous-good");
      const prevName = path.join(prevDir, `${sha256Of(existing).slice(0, 16)}.json`);
      if (!fs.existsSync(prevName)) atomicWritePrivate(prevName, existing);
      const prevFiles = fs.existsSync(prevDir) ? fs.readdirSync(prevDir).filter(n => n.endsWith(".json"))
        .map(name => ({ name, mtime: fs.statSync(path.join(prevDir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime) : [];
      for (const item of prevFiles.slice(3)) fs.rmSync(path.join(prevDir, item.name), { force: true });
    }
    if (!existing || sha256Of(existing) !== sha) atomicWritePrivate(target, raw);
  } catch (error) {
    console.warn(`[config-protection] 更新最后有效副本失败 (${path.basename(filePath)}):`, (error as NodeJS.ErrnoException).code ?? "write_error");
  }
}

function quarantineRaw(filePath: string, raw: Buffer, options: { dataDir?: string; maxQuarantine?: number }): string {
  const dir = rootFor(filePath, options);
  const digest = sha256Of(raw);
  const short = digest.slice(0, 12);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const files = fs.readdirSync(dir).filter((name) => name.startsWith("corrupted-") && name.endsWith(".bin"));
    const duplicate = files.find((name) => name.includes(`-${short}.bin`));
    if (duplicate) return path.join(dir, duplicate);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = path.join(dir, `corrupted-${stamp}-${short}.bin`);
    atomicWritePrivate(target, raw);
    const limit = options.maxQuarantine ?? 5;
    const stale = files
      .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(Math.max(0, limit - 1));
    for (const item of stale) fs.rmSync(path.join(dir, item.name), { force: true });
    return target;
  } catch (error) {
    console.warn(`[config-protection] 隔离副本保存失败 (${path.basename(filePath)}):`, (error as NodeJS.ErrnoException).code ?? "write_error");
    return "";
  }
}

function hasLastGood(filePath: string, options: { dataDir?: string }): boolean {
  try { return fs.statSync(lastGoodFile(filePath, options)).isFile(); } catch { return false; }
}

function parseText<T>(raw: string, options: ProtectedJsonOptions<T>, filePath: string): T {
  const text = raw.replace(/^\uFEFF/, "");
  if (!text.trim()) throw new ConfigProtectionError("empty", filePath, "配置文件为空", { hasLastGood: hasLastGood(filePath, options) });
  let value: unknown;
  try { value = options.parse ? options.parse(text) : JSON.parse(text); }
  catch (error) {
    if (isConfigProtectionError(error)) throw error;
    const msg = (error as Error).message;
    const truncated = /Unexpected end|end of JSON/i.test(msg) || (text.trimStart().startsWith("{") && !text.trimEnd().endsWith("}"));
    throw new ConfigProtectionError(truncated ? "truncated" : "invalid_json", filePath,
      truncated ? "配置文件内容被截断" : "配置文件不是合法 JSON", { hasLastGood: hasLastGood(filePath, options) });
  }
  let checked: T | undefined;
  try { checked = options.validate(value); }
  catch (error) {
    if (isConfigProtectionError(error)) throw error;
    throw new ConfigProtectionError("invalid_structure", filePath, "配置结构校验失败", { hasLastGood: hasLastGood(filePath, options) });
  }
  if (checked === undefined) {
    throw new ConfigProtectionError("invalid_structure", filePath, "配置结构不合法", { hasLastGood: hasLastGood(filePath, options) });
  }
  return checked;
}

function failureResult<T>(filePath: string, options: ProtectedJsonOptions<T>, raw: Buffer, error: ConfigProtectionError): ProtectedReadResult<T> {
  const q = quarantineRaw(filePath, raw, options);
  error.detail.sha256 = sha256Of(raw);
  if (q) error.detail.quarantinePath = q;
  error.detail.hasLastGood = hasLastGood(filePath, options);
  console.error("[config-protection]", error.toDiagnostic());
  return { ok: false, state: "error", error };
}

/**
 * 只读检查：区分 missing 与各类损坏；损坏原件保持原字节不动，并尽力保全隔离副本与最后有效副本。
 * 永不把损坏回落成 fallback 默认值。读取成功且合法时顺带维护 last-good（失败只告警不阻断读取）。
 */
export function inspectProtectedJson<T>(filePath: string, options: ProtectedJsonOptions<T>): ProtectedReadResult<T> {
  let raw: Buffer | null;
  try { raw = readBytesOrNull(filePath); }
  catch (error) {
    return { ok: false, state: "error", error: new ConfigProtectionError("unreadable", filePath, "配置文件读取失败", { causeCode: (error as NodeJS.ErrnoException).code ?? "read_error", hasLastGood: hasLastGood(filePath, options) }) };
  }
  if (raw === null) return { ok: true, state: "missing", value: options.fallback?.() };
  try {
    const value = parseText(raw.toString("utf-8"), options, filePath);
    rememberLastGood(filePath, raw, options);
    return { ok: true, state: "present", value, raw: raw.toString("utf-8"), sha256: sha256Of(raw) };
  } catch (error) {
    if (isConfigProtectionError(error)) return failureResult(filePath, options, raw, error);
    return { ok: false, state: "error", error: new ConfigProtectionError("unreadable", filePath, "配置文件解码失败", { causeCode: (error as NodeJS.ErrnoException).code ?? "read_error", hasLastGood: hasLastGood(filePath, options) }) };
  }
}

/**
 * 供现有同步读入口使用：仅 missing 返回 fallback；损坏/不可读/版本不支持一律抛 ConfigProtectionError，
 * 阻断调用方随后「拿到空表/默认值再 push 保存」覆盖原件。
 */
export function readProtectedJsonOrThrow<T>(filePath: string, options: ProtectedJsonOptions<T>): T {
  const result = inspectProtectedJson(filePath, options);
  if (result.ok) return result.value as T;
  throw result.error;
}

/**
 * 原子写入并维护最后有效副本。调用方必须自行持有对应目录锁（lockConfigDirectory(dataDir)），本函数不加锁以免嵌套。
 * 写前复查：
 *  - expectedSha256 提供时，磁盘当前 sha256 必须一致，否则抛 concurrent_change（防止覆盖其他进程刚写的改动）；
 *  - 只要磁盘当前文件存在，就必须仍是可解析、结构合法的内容，否则拒绝覆盖（即使调用方用默认对象调写）。
 */
export function writeProtectedJson<T>(filePath: string, value: T, options: ProtectedJsonOptions<T>, expectedSha256?: string): string {
  const nextRaw = options.serialize ? options.serialize(value) : JSON.stringify(value, null, 2);
  let before: Buffer | null;
  try { before = readBytesOrNull(filePath); }
  catch (error) { throw new ConfigProtectionError("unreadable", filePath, "写入前读取原文件失败", { causeCode: (error as NodeJS.ErrnoException).code ?? "read_error" }); }
  if (before === null) {
    if (expectedSha256 !== undefined) throw new ConfigProtectionError("concurrent_change", filePath, "配置文件在保存前被删除");
  } else {
    const beforeSha = sha256Of(before);
    if (expectedSha256 !== undefined && beforeSha !== expectedSha256) {
      throw new ConfigProtectionError("concurrent_change", filePath, "配置已被其他程序修改，请重新加载后再保存", { sha256: beforeSha });
    }
    try { parseText(before.toString("utf-8"), options, filePath); }
    catch (error) {
      if (isConfigProtectionError(error)) throw failureErrorOnly(filePath, options, before, error);
      throw error;
    }
    rememberLastGood(filePath, before, options);
  }
  try {
    atomicWritePrivate(filePath, nextRaw);
  } catch (error) {
    throw new ConfigProtectionError("write_failed", filePath, "配置写入失败", {
      causeCode: (error as NodeJS.ErrnoException).code ?? "write_error",
      hasLastGood: hasLastGood(filePath, options),
    });
  }
  const sha = sha256Of(nextRaw);
  rememberLastGood(filePath, Buffer.from(nextRaw), options);
  return sha;
}

export function atomicWriteProtectedBytes(filePath: string, data: string | Buffer): void {
  atomicWritePrivate(filePath, data);
}

export function sha256Hex(data: Buffer | string): string {
  return sha256Of(data);
}

function failureErrorOnly<T>(filePath: string, options: ProtectedJsonOptions<T>, raw: Buffer, error: ConfigProtectionError): ConfigProtectionError {
  const q = quarantineRaw(filePath, raw, options);
  error.detail.sha256 = sha256Of(raw);
  if (q) error.detail.quarantinePath = q;
  error.detail.hasLastGood = hasLastGood(filePath, options);
  return error;
}

export function listRecoveryPoints<T = unknown>(filePath: string, options: ProtectedJsonOptions<T>): RecoveryPoint[] {
  const dir = rootFor(filePath, options);
  const out: RecoveryPoint[] = [];
  try {
    const good = path.join(dir, "last-good.json");
    try {
      const stat = fs.statSync(good);
      const bytes = fs.readFileSync(good);
      out.push({ kind: "last-good", sha256: sha256Of(bytes), size: stat.size, mtimeMs: stat.mtimeMs, file: good });
    } catch { /* 尚未生成 */ }
    const prevDir = path.join(dir, "previous-good");
    try {
      for (const name of fs.readdirSync(prevDir)) {
        if (!name.endsWith(".json")) continue;
        const file = path.join(prevDir, name);
        try {
          const stat = fs.statSync(file);
          const bytes = fs.readFileSync(file);
          // 再次确认是有效内容才列入可恢复点
          parseText(bytes.toString("utf-8"), options, filePath);
          out.push({ kind: "previous-good", sha256: sha256Of(bytes), size: stat.size, mtimeMs: stat.mtimeMs, file });
        } catch { /* 跳过无效 */ }
      }
    } catch { /* 尚无次新副本 */ }
    for (const name of fs.readdirSync(dir)) {
      if (!name.startsWith("corrupted-") || !name.endsWith(".bin")) continue;
      const file = path.join(dir, name);
      try {
        const stat = fs.statSync(file);
        const bytes = fs.readFileSync(file);
        out.push({ kind: "quarantine", sha256: sha256Of(bytes), size: stat.size, mtimeMs: stat.mtimeMs, file });
      } catch { /* 已被清理 */ }
    }
  } catch { /* 目录不存在 */ }
  // 恢复逻辑需要原路径，但 JSON、对象展开和 IPC 只应携带恢复点元数据。
  for (const point of out) Object.defineProperty(point, "file", { enumerable: false });
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export type RecoverySource = { kind: "last-good" } | { kind: "previous-good"; sha256: string } | { kind: "quarantine"; sha256: string };

/**
 * 显式恢复到已校验的恢复源（不修改文件路径之外的任何内容，不自动触发）。
 * 调用方必须持有对应目录锁。恢复前会把当前磁盘原件按 sha256 去重存入隔离副本，因此恢复本身也可回退。
 */
export function recoverProtectedJson<T>(filePath: string, source: RecoverySource, options: ProtectedJsonOptions<T>): { sha256: string } {
  const target = source.kind === "last-good"
    ? lastGoodFile(filePath, options)
    : source.kind === "previous-good"
      ? listRecoveryPoints(filePath, options).find((p) => p.kind === "previous-good" && p.sha256 === source.sha256)?.file
      : listRecoveryPoints(filePath, options).find((p) => p.kind === "quarantine" && p.sha256 === source.sha256)?.file;
  if (!target) throw new ConfigProtectionError("unreadable", filePath, "找不到指定的恢复副本");
  const bytes = fs.readFileSync(target);
  // 恢复源必须通过同一校验，失败则原件不动。
  parseText(bytes.toString("utf-8"), options, filePath);
  const sourceSha = sha256Of(bytes);
  const current = readBytesOrNull(filePath);
  if (current && sha256Of(current) === sourceSha) return { sha256: sourceSha };
  if (current !== null) failureErrorOnly(filePath, options, current, new ConfigProtectionError("invalid_json", filePath, "恢复前保全当前原件"));
  try { atomicWritePrivate(filePath, bytes); }
  catch (error) {
    throw new ConfigProtectionError("write_failed", filePath, "恢复写入失败", { causeCode: (error as NodeJS.ErrnoException).code ?? "write_error" });
  }
  const after = fs.readFileSync(filePath);
  if (sha256Of(after) !== sourceSha) throw new ConfigProtectionError("unreadable", filePath, "恢复后校验不一致");
  // 注意：恢复旧版本时不能把 last-good.json 反向覆盖成旧版；last-good 始终保持最新已知有效内容。
  // 被替换的当前磁盘字节已在上方保全进隔离区，可再次回退。
  if (!hasLastGood(filePath, options)) rememberLastGood(filePath, after, options);
  return { sha256: sourceSha };
}
