import { z } from "zod";

export const PROMPT_CONFIG_FILE = "system-prompts-v2.json";

export const templateFields = z.object({ name: z.string().trim().min(1), description: z.string(),
  prompt: z.string().refine(value => !!value.trim()), agentType: z.string().optional() });
const id = z.string().min(1);
export const legacyTemplateSchema = templateFields.extend({ id, customized: z.boolean().optional() });
const templateOverride = templateFields.partial().extend({ id });
export const storeSchema = z.object({ version: z.literal(2),
  // 旧版 v2 曾在这里保存主对话人格和协作模式；读取时忽略，下次保存时清理。
  main: z.unknown().optional(), modes: z.unknown().optional(), rolesInJson: z.literal(true).optional(),
  defaultUpgrade: z.literal(1).optional(), templates: z.array(templateOverride),
  legacyPrompts: z.array(z.unknown()).optional(), legacyTemplates: z.array(z.unknown()).optional(),
  migration: z.object({ backup: z.string().regex(/^prompts-v2-[a-f0-9]{16}$/), templateHash: z.string().regex(/^[a-f0-9]{64}$/).optional(), skippedTemplates: z.number().int().positive().optional() }).optional(),
}).strict();
export type PromptStore = Omit<z.infer<typeof storeSchema>, "main" | "modes" | "rolesInJson">;

export const builtinTemplateTypes = new Map([["default-builder", "builder"], ["default-evaluator", "evaluator"]]);
export const retiredIds = new Set(["mint", "mint-designer", "default-orchestrator"]);

/** Shared by configuration loading and the memory worker's validation check. */
export function assertPromptStoreEntries(config: Pick<PromptStore, "templates">): void {
  if (new Set(config.templates.map(item => item.id)).size !== config.templates.length) throw new Error("执行模板包含重复 ID");
  for (const template of config.templates) {
    if (retiredIds.has(template.id)) throw new Error("主对话和旧角色不能注册为执行模板");
    const type = builtinTemplateTypes.get(template.id);
    if (!type) templateFields.parse(template);
    else if (template.agentType !== undefined && template.agentType !== type) throw new Error("内置模板不可修改执行类型");
  }
}
