import path from "node:path";
import { EM_PATH, EM_SCHEMA_VERSION, getPath } from "./em-settings-schema";
import { ConfigProtectionError, readProtectedJsonOrThrow, writeProtectedJson } from "./config-protection";

export function assertSupportedEmVersion(data: Record<string, unknown>, filePath: string): void {
  const schema = getPath(data, EM_PATH.migrationSchemaVersion);
  if (schema !== undefined && schema !== EM_SCHEMA_VERSION) {
    throw new ConfigProtectionError("unsupported_version", filePath, "配置来自不受支持的结构版本");
  }
  const native = getPath(data, EM_PATH.migrationNativeVersion) ?? data.nativeConfigVersion;
  if (native !== undefined && native !== 1) {
    throw new ConfigProtectionError("unsupported_version", filePath, "配置来自不受支持的原生迁移版本");
  }
}

export function validateEmSettings(filePath: string) {
  return (value: unknown): Record<string, unknown> | undefined => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const data = value as Record<string, unknown>;
    assertSupportedEmVersion(data, filePath);
    return data;
  };
}

function options(file: string) {
  return { dataDir: path.dirname(file), validate: validateEmSettings(file), fallback: () => ({}) };
}

export function readSharedSettings(file: string) {
  return readProtectedJsonOrThrow<Record<string, unknown>>(file, options(file));
}

/** Caller holds the settings directory lock across the read and write. */
export function writeSharedSettings(file: string, data: Record<string, unknown>) {
  writeProtectedJson(file, data, options(file));
}
