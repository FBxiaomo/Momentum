/** 执行模板提示配置的唯一真源；读接口不写盘，迁移在显式初始化／保存时提交。 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { DESIGNER_TEMPLATE_DIR } from "../../shared/designer-templates";
import type { AgentTemplate } from "./agent-templates";
import { emHome, getResourcesDir } from "../utils/paths";
import { atomicWrite, encode, lockConfigDirectory, readText } from "./native-config-storage";

import { PROMPT_CONFIG_FILE, assertPromptStoreEntries, builtinTemplateTypes, legacyTemplateSchema, retiredIds, storeSchema, templateFields, type PromptStore } from "./prompt-config-schema";

interface Defaults { templates: AgentTemplate[]; legacyDesigner: string; legacyHashes: Record<string, string> }
/** Explicit legacy choices survive hash matching until the one-time upgrade is committed. */
interface LegacyIntent { templateIds: string[]; skippedTemplates?: number }
interface Snapshot { config: PromptStore; raw: string | null; legacy?: { prompts: string | null; templates: string | null }; legacyIntent?: LegacyIntent }
const hash = (value: unknown): string => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const configPath = () => path.join(emHome(), PROMPT_CONFIG_FILE);
const legacyConfigPath = () => path.join(emHome(), "system-prompts.json");
const templatesPath = () => path.join(emHome(), "agent-templates.json");
let defaultsCache: { file: string; value: Defaults } | undefined;
const lastValid = new Map<string, Snapshot>();

function parseJson(raw: string, file: string): unknown {
  try { return JSON.parse(raw.replace(/^\uFEFF/, "")); }
  catch { throw new Error(`提示词配置不是合法 JSON：${file}（原文件已保留）`); }
}
function unique(items: Array<{ id: string }>, label: string): void {
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error(`${label}包含重复 ID`);
}

export function getPromptDefaults(): Defaults {
  const file = path.join(getResourcesDir(), "prompts", "defaults.json");
  if (defaultsCache?.file === file) return structuredClone(defaultsCache.value);
  let raw: unknown;
  try { raw = parseJson(fs.readFileSync(file, "utf8"), file); }
  catch { throw new Error(`无法加载应用默认提示词：${file}`); }
  const nonempty = z.string().refine(value => !!value.trim());
  const parsed = z.object({ version: z.literal(1),
    templates: z.array(legacyTemplateSchema),
    design: z.object({ guidelines: nonempty, legacyPrefix: nonempty, legacySuffix: nonempty }),
    legacyHashes: z.record(z.string(), z.string()),
  }).safeParse(raw);
  if (!parsed.success) throw new Error(`应用默认提示词格式无效：${file}`);
  const data = parsed.data;
  if (data.templates.length !== 2 || !["default-builder", "default-evaluator"].every(id => data.templates.some(template => template.id === id && template.agentType === (id === "default-builder" ? "builder" : "evaluator")))) throw new Error(`应用默认执行模板不完整：${file}`);
  const value: Defaults = { templates: data.templates.map(item => ({ ...item, agentType: item.agentType ?? "custom" })),
    legacyDesigner: [data.design.legacyPrefix, data.design.guidelines, data.design.legacySuffix, `## 设计资源说明\n模板目录：${DESIGNER_TEMPLATE_DIR}/`].join("\n\n"), legacyHashes: data.legacyHashes };
  unique(value.templates, "内置模板");
  defaultsCache = { file, value };
  return structuredClone(value);
}

function emptyStore(): PromptStore { return { version: 2, templates: [] }; }
function validated(config: unknown): PromptStore {
  const parsed = storeSchema.safeParse(config);
  if (!parsed.success) throw new Error(`提示词配置字段无效：${configPath()}（原文件已保留）`);
  const { main: _main, modes: _modes, rolesInJson: _roles, ...store } = parsed.data;
  assertPromptStoreEntries(store);
  return store;
}

function convertLegacy(raw: string | null, templatesRaw: string | null): Pick<Snapshot,"config"|"legacyIntent"> {
  const config = emptyStore();
  const legacyIntent:LegacyIntent={templateIds:[]};
  const legacy = raw === null ? {} : parseJson(raw, legacyConfigPath());
  if (!legacy || typeof legacy !== "object" || Array.isArray(legacy)) throw new Error("旧提示词配置必须是对象");
  const data = legacy as { prompts?: Array<Record<string, unknown>> };
  if (data.prompts !== undefined && !Array.isArray(data.prompts)) throw new Error("旧提示词列表格式无效");
  // 未选中的自定义提示词也保留；不会参与新版运行时优先级。
  if (data.prompts?.length) config.legacyPrompts = structuredClone(data.prompts);
  if (templatesRaw !== null) {
    const archived = z.array(z.unknown()).parse(parseJson(templatesRaw, templatesPath()));
    const templates = archived.flatMap(row => {
      const decoded = legacyTemplateSchema.safeParse(row);
      return decoded.success ? [decoded.data] : [];
    });
    if (archived.length !== templates.length) legacyIntent.skippedTemplates = archived.length - templates.length;
    unique(templates, "旧执行模板");
    const defaults = getPromptDefaults();
    for (const template of templates) {
      if (retiredIds.has(template.id)) continue;
      const baseline = defaults.templates.find(item => item.id === template.id);
      if (!baseline) config.templates.push({ id: template.id, ...templateFields.parse(template), agentType: template.agentType ?? "custom" });
      else {
        const saved: PromptStore["templates"][number] = { id: template.id };
        if(template.customized)legacyIntent.templateIds.push(template.id);
        for (const key of ["name", "description"] as const) if (template[key] !== baseline[key]) saved[key] = template[key];
        const oldHash = defaults.legacyHashes[template.id === "default-builder" ? "BUILDER_AGENT_PROMPT" : "EVALUATOR_AGENT_PROMPT"];
        if (template.customized || hash(template.prompt) !== oldHash) saved.prompt = template.prompt;
        if (Object.keys(saved).length > 1) config.templates.push(saved);
      }
    }
    config.legacyTemplates = archived;
  }
  return {config:validated(config),legacyIntent};
}

function strictSnapshot(): Snapshot {
  const raw = readText(configPath());
  const cached = lastValid.get(configPath());
  if (raw !== null && cached && !cached.legacy && cached.raw === raw) return structuredClone(cached);
  if (raw !== null) return { config: validated(parseJson(raw, configPath())), raw };
  const prompts = readText(legacyConfigPath());
  const parsed = prompts === null ? undefined : parseJson(prompts, legacyConfigPath());
  // Some development builds wrote v2 under the unversioned filename.
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && "version" in parsed) {
    return { config: validated(parsed), raw, legacy: { prompts, templates: readText(templatesPath()) } };
  }
  const templates = readText(templatesPath());
  return { ...convertLegacy(prompts, templates), raw, ...(prompts !== null || templates !== null ? { legacy: { prompts, templates } } : {}) };
}
function readSnapshot(): Snapshot {
  getPromptDefaults(); // 默认资源损坏不能被当作用户配置错误而静默兜底。
  try {
    const snapshot = strictSnapshot();
    lastValid.set(configPath(), structuredClone(snapshot));
    return snapshot;
  } catch (error) {
    const previous = lastValid.get(configPath());
    console.warn(`[prompts] ${error instanceof Error ? error.message : "提示词配置读取失败"}。${previous ? "当前沿用上一份有效配置" : "当前使用应用默认配置"}，未应用本次文件修改。`);
    return previous ? structuredClone(previous) : { config: emptyStore(), raw: null };
  }
}
function upgradedTemplateOverrides(config: PromptStore,intent?:LegacyIntent): PromptStore["templates"] {
  if (config.defaultUpgrade === 1) return config.templates;
  const defaults = getPromptDefaults();
  return config.templates.map(template=>{
    if(intent?.templateIds.includes(template.id))return template;
    const hashes = defaults.legacyHashes;
    const previous = template.id === "default-builder"
      ? [hashes.BUILDER_BEFORE_RULE_SPLIT, hashes.BUILDER_BEFORE_PROMPT_FOCUS, hashes.BUILDER_BEFORE_ASSEMBLY]
      : template.id === "default-evaluator"
        ? [hashes.EVALUATOR_BEFORE_PROMPT_FOCUS, hashes.EVALUATOR_BEFORE_ASSEMBLY] : [];
    if(template.prompt!==undefined&&previous.includes(hash(template.prompt))){const {prompt:_prompt,...rest}=template;return rest;}
    return template;
  });
}
function resolvedTemplates(config: PromptStore,intent?:LegacyIntent): AgentTemplate[] {
  const defaults = getPromptDefaults();
  config={...config,templates:upgradedTemplateOverrides(config,intent)};
  return [...defaults.templates.map(template => ({ ...template, ...config.templates.find(item => item.id === template.id), agentType: template.agentType })),
    ...config.templates.filter(template => !builtinTemplateTypes.has(template.id)).map(template => ({ ...templateFields.parse(template), id: template.id, agentType: template.agentType ?? "custom" }))]
    .map(template => ({ ...template, customized: config.templates.some(item => item.id === template.id && item.prompt !== undefined), revision: hash(template) }));
}
function checkRevision(actual: string | undefined, expected?: string): void {
  if (expected !== undefined && actual !== expected) throw new Error("此项提示词已被其他窗口或程序修改，请重新打开后保存（当前编辑未覆盖磁盘）");
}

/** Commit the new format separately. Downgrades still see the original legacy files. */
function commit(snapshot: Snapshot, config: PromptStore): void {
  config = validated(config);
  if (snapshot.legacy && !config.migration) {
    const { prompts, templates } = snapshot.legacy;
    const backup = `prompts-v2-${hash([prompts, templates]).slice(0, 16)}`;
    const dir = path.join(emHome(), "config-backups", backup);
    if (prompts !== null) atomicWrite(path.join(dir, "system-prompts.json"), prompts);
    if (templates !== null) atomicWrite(path.join(dir, "agent-templates.json"), templates);
    const skippedTemplates = snapshot.legacyIntent?.skippedTemplates;
    config.migration = { backup, ...(skippedTemplates ? { skippedTemplates } : {}) };
  }
  if (readText(configPath()) !== snapshot.raw || (snapshot.legacy &&
    (readText(legacyConfigPath()) !== snapshot.legacy.prompts || readText(templatesPath()) !== snapshot.legacy.templates))) {
    throw new Error("提示词配置已更新，请重新加载后保存");
  }
  atomicWrite(configPath(), encode(config));
  lastValid.set(configPath(), { config, raw: encode(config) });
}
function mutate(edit: (config: PromptStore) => void): void {
  const release = lockConfigDirectory(emHome());
  try {
    let snapshot = strictSnapshot();
    // Any edit may convert the old format; persist its explicit choices before losing that context.
    initializeSnapshot(snapshot);
    snapshot = strictSnapshot();
    const config = structuredClone(snapshot.config);
    edit(config);
    commit(snapshot, config);
  } finally { release(); }
}
/** 默认正文只升级一次，之后显式保存可以有意复用与历史默认完全相同的文本。 */
function initializeSnapshot(snapshot:Snapshot):void {
  if (snapshot.config.defaultUpgrade === 1) {
    if (snapshot.legacy) commit(snapshot, snapshot.config);
    return;
  }
  const config = structuredClone(snapshot.config);
  config.templates = upgradedTemplateOverrides(config, snapshot.legacyIntent);
  config.defaultUpgrade = 1;
  commit(snapshot, config);
}
export function initializePromptConfiguration(): void {
  const release=lockConfigDirectory(emHome());
  try {initializeSnapshot(strictSnapshot());}finally{release();}
}

/** 初始化失败保留设置入口；读接口仍独立报告坏配置，默认资源损坏仍阻止相关会话创建。 */
export function initializePromptConfigurationForStartup(): string | undefined {
  try { initializePromptConfiguration(); }
  catch (error) {
    const warning = `提示词配置初始化未完成：${error instanceof Error ? error.message : "未知错误"}。原配置或迁移备份已保留，可在设置中检查。`;
    try { strictSnapshot(); } catch { /* 解析失败由只读入口提供当前诊断，不阻断应用其余IPC注册。 */ }
    return warning;
  }
}

export function getConfiguredTemplates(): AgentTemplate[] { const snapshot=readSnapshot();return resolvedTemplates(snapshot.config,snapshot.legacyIntent); }
export function saveConfiguredTemplate(id: string, input: Partial<AgentTemplate>, expectedRevision?: string): AgentTemplate {
  mutate(config => {
    const before = resolvedTemplates(config).find(template => template.id === id);
    checkRevision(before?.revision, expectedRevision);
    if (builtinTemplateTypes.has(id)) {
      if (Object.keys(input).some(key => key !== "prompt")) throw new Error("内置执行模板仅支持修改提示词");
      templateFields.shape.prompt.parse(input.prompt);
      const saved = config.templates.find(item => item.id === id) ?? { id };
      saved.prompt = input.prompt;
      config.templates = [...config.templates.filter(item => item.id !== id), saved];
    } else {
      const value = templateFields.parse({ ...before, ...input });
      const next = { id, ...value, agentType: value.agentType ?? "custom" };
      const index = config.templates.findIndex(item => item.id === id);
      if (index < 0) config.templates.push(next); else config.templates[index] = next;
    }
  });
  return getConfiguredTemplates().find(template => template.id === id)!;
}
export function removeConfiguredTemplate(id: string, restore: boolean, expectedRevision?: string): AgentTemplate | undefined {
  mutate(config => {
    const before = resolvedTemplates(config).find(template => template.id === id);
    if (!before) throw new Error("模板不存在");
    checkRevision(before.revision, expectedRevision);
    if (restore) {
      if (!builtinTemplateTypes.has(id)) throw new Error("该模板不支持恢复");
      const saved = config.templates.find(item => item.id === id);
      if (saved) { delete saved.prompt; if (Object.keys(saved).length === 1) config.templates = config.templates.filter(item => item.id !== id); }
    } else {
      if (builtinTemplateTypes.has(id)) throw new Error("系统内置模板不可删除");
      config.templates = config.templates.filter(item => item.id !== id);
    }
  });
  return getConfiguredTemplates().find(template => template.id === id);
}
