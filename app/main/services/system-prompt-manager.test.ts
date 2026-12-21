import beforeAssembly from "./__fixtures__/prompts-before-assembly.json";
import beforeFocus from "./__fixtures__/prompts-before-focus.json";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ app: { isPackaged: false } }));
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "em-prompt-config-")); vi.stubEnv("MOMENTUM_HOME", root); vi.resetModules(); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
const file = () => path.join(root, "system-prompts-v2.json");
const legacyFile = () => path.join(root, "system-prompts.json");
const oldFile = () => path.join(root, "agent-templates.json");
const write = (data: unknown) => fs.writeFileSync(file(), JSON.stringify(data));
const writeLegacy = (data: unknown) => fs.writeFileSync(legacyFile(), JSON.stringify(data));
const read = () => JSON.parse(fs.readFileSync(file(), "utf8"));

describe("unified prompt configuration", () => {
  it.each(["templates", "design"])("rejects incomplete bundled %s instead of starting with empty templates", async missing => {
    const dir = path.join(root, "resources", "prompts"); fs.mkdirSync(dir, { recursive: true });
    const defaults = JSON.parse(fs.readFileSync(path.resolve("resources/prompts/defaults.json"), "utf8"));
    if (missing === "templates") defaults.templates = [];
    if (missing === "design") defaults.design.guidelines = "";
    fs.writeFileSync(path.join(dir, "defaults.json"), JSON.stringify(defaults));
    const paths = await import("../utils/paths"); vi.spyOn(paths, "getResourcesDir").mockReturnValue(path.dirname(dir));
    const manager = await import("./system-prompt-manager");
    expect(() => manager.getPromptDefaults()).toThrow(/应用/);
    expect(() => manager.getConfiguredTemplates()).toThrow(/应用/);
    expect(fs.existsSync(file())).toBe(false);
  });
  it("rejects external overrides of builtin execution types", async () => {
    write({ version: 2, templates: [{ id: "default-builder", agentType: "designer" }] });
    const manager = await import("./system-prompt-manager");
    expect(() => manager.initializePromptConfiguration()).toThrow("执行类型");
    expect(manager.getConfiguredTemplates().find(template => template.id === "default-builder")?.agentType).toBe("builder");
    expect(read().templates[0].agentType).toBe("designer");
  });
  it("reads defaults without creating files and keeps required methods", async () => {
    const manager = await import("./system-prompt-manager");
    const defaults = manager.getPromptDefaults();
    expect(defaults.templates.map(template => template.id)).toEqual(["default-builder", "default-evaluator"]);
    const core=(await import("./agent-context-rules")).getAgentDeliveryRules();
    expect(core).toContain("实际版本");expect(core).toContain("上下文");expect(core).not.toContain("<thinking_language>");
    expect(fs.existsSync(file())).toBe(false);
    expect(fs.existsSync(oldFile())).toBe(false);
  });
  it("still loads v2 configs with removed main/modes fields and strips them on save", async () => {
    const manager = await import("./system-prompt-manager");
    write({ version: 2, rolesInJson: true, main: { nickname: "Mori", personality: "OLD", rules: "OLD" },
      modes: [{ id: "ui-design", name: "UI", prompt: "OLD_MODE", defaultEnabled: true }], templates: [] });
    expect(manager.getConfiguredTemplates().find(template => template.id === "default-evaluator")).toBeDefined();
    manager.saveConfiguredTemplate("default-builder", { prompt: "NEW_PROMPT" });
    const stored = read();
    expect(stored).not.toHaveProperty("main");
    expect(stored).not.toHaveProperty("modes");
    expect(stored).not.toHaveProperty("rolesInJson");
    expect(stored.templates).toContainEqual({ id: "default-builder", prompt: "NEW_PROMPT" });
  });
  it("does not mutate legacy files on read and preserves custom templates and metadata during migration", async () => {
    writeLegacy({ prompts: [{ id: "selected", content: "LEGACY_MAIN", name: "A" }, { id: "unused", content: "UNSELECTED_CUSTOM", name: "B" }], defaultPromptId: "selected",
      conversation: { main: { nickname: "Mori", personality: "CUSTOM_PERSONALITY" }, modes: [{ id: "my-mode", name: "写作", scenario: "写报告时", prompt: "\nCUSTOM_MODE\n", defaultEnabled: true }] } });
    const oldTemplates = JSON.stringify([{ id: "default-builder", name: "我的构建者", description: "历史描述", prompt: "\nCUSTOM_BUILDER\n", agentType: "builder", customized: true, model: "retired" },
      { id: "my-template", name: "我的模板", description: "原描述", prompt: "\nCUSTOM_TEMPLATE\n", agentType: "custom" }]);
    fs.writeFileSync(oldFile(), oldTemplates);
    const before = fs.readFileSync(legacyFile(), "utf8");
    const manager = await import("./system-prompt-manager");
    expect(manager.getConfiguredTemplates().find(template => template.id === "default-builder")).toMatchObject({ name: "我的构建者", description: "历史描述", prompt: "\nCUSTOM_BUILDER\n" });
    expect(fs.readFileSync(legacyFile(), "utf8")).toBe(before);
    manager.initializePromptConfiguration();
    expect(read().version).toBe(2);
    expect(read().legacyPrompts[1].content).toBe("UNSELECTED_CUSTOM");
    expect(read()).not.toHaveProperty("main");
    expect(read()).not.toHaveProperty("modes");
    expect(manager.getConfiguredTemplates().find(template => template.id === "default-builder")).toMatchObject({ name: "我的构建者", description: "历史描述", prompt: "\nCUSTOM_BUILDER\n" });
    expect(manager.getConfiguredTemplates().find(template => template.id === "my-template")?.prompt).toBe("\nCUSTOM_TEMPLATE\n");
    expect(fs.readFileSync(oldFile(), "utf8")).toBe(oldTemplates);
    expect(fs.readFileSync(legacyFile(), "utf8")).toBe(before);
    const backup = path.join(root, "config-backups", read().migration.backup);
    expect(fs.readFileSync(path.join(backup, "system-prompts.json"), "utf8")).toBe(before);
    expect(fs.readFileSync(path.join(backup, "agent-templates.json"), "utf8")).toBe(oldTemplates);
    const migrated = fs.readFileSync(file(), "utf8"); manager.initializePromptConfiguration();
    expect(fs.readFileSync(file(), "utf8")).toBe(migrated);
  });
  it("preserves manual template text even without the historical customized marker", async () => {
    fs.writeFileSync(oldFile(), JSON.stringify([{ id: "default-evaluator", name: "Eva", description: "desc", prompt: "MANUAL_OVERRIDE", agentType: "evaluator" }]));
    const { initializePromptConfiguration, getConfiguredTemplates } = await import("./system-prompt-manager");
    initializePromptConfiguration();
    expect(getConfiguredTemplates().find(item => item.id === "default-evaluator")?.prompt).toBe("MANUAL_OVERRIDE");
  });
  it("keeps unrelated edits and rejects a stale edit to the same template", async () => {
    const manager = await import("./system-prompt-manager");
    manager.saveConfiguredTemplate("custom-template-id", { name: "Custom", description: "A", prompt: "MODE", agentType: "custom" });
    const initial = manager.getConfiguredTemplates().find(template => template.id === "default-builder")!;
    manager.saveConfiguredTemplate("default-builder", { prompt: "FIRST" }, initial.revision);
    expect(manager.getConfiguredTemplates().some(item => item.id === "custom-template-id")).toBe(true);
    expect(() => manager.saveConfiguredTemplate("default-builder", { prompt: "STALE" }, initial.revision)).toThrow("其他窗口");
    expect(manager.getConfiguredTemplates().find(template => template.id === "default-builder")?.prompt).toBe("FIRST");
  });
  it("keeps the last good snapshot on bad external edits but never overwrites the invalid file on save", async () => {
    const manager = await import("./system-prompt-manager");
    manager.saveConfiguredTemplate("default-builder", { prompt: "Saved" });
    fs.writeFileSync(file(), '{"version":2,"broken"');
    expect(manager.getConfiguredTemplates().find(template => template.id === "default-builder")?.prompt).toBe("Saved");
    expect(() => manager.saveConfiguredTemplate("default-builder", { prompt: "Other" })).toThrow("合法 JSON");
    expect(fs.readFileSync(file(), "utf8")).toBe('{"version":2,"broken"');
  });
  it("rejects unknown versions and invalid legacy metadata without modifying either source", async () => {
    write({ version: 77, templates: [] });
    fs.writeFileSync(oldFile(), "[]");
    const manager = await import("./system-prompt-manager");
    expect(() => manager.initializePromptConfiguration()).toThrow("字段无效");
    expect(read().version).toBe(77); expect(fs.readFileSync(oldFile(), "utf8")).toBe("[]");
  });
  it("retains both original files if committing the new authority fails, then retries safely", async () => {
    writeLegacy({ prompts: [{ id: "x", content: "ORIGINAL" }], defaultPromptId: "x" }); fs.writeFileSync(oldFile(), "[]");
    const before = fs.readFileSync(legacyFile(), "utf8");
    const manager = await import("./system-prompt-manager");
    const rename = fs.renameSync;
    vi.spyOn(fs, "renameSync").mockImplementation((from, to) => { if (String(to) === file()) throw new Error("DISK_ERROR"); return rename(from, to); });
    expect(() => manager.initializePromptConfiguration()).toThrow("DISK_ERROR");
    expect(fs.readFileSync(legacyFile(), "utf8")).toBe(before); expect(fs.readFileSync(oldFile(), "utf8")).toBe("[]");
    vi.restoreAllMocks(); manager.initializePromptConfiguration();
    expect(read().legacyPrompts[0].content).toBe("ORIGINAL");
  });
  it("migrates valid settings even when one old template contains no prompt", async () => {
    writeLegacy({ prompts: [{ id: "custom", content: "MY_MAIN" }], defaultPromptId: "custom" });
    const original = JSON.stringify([
      { id: "empty", name: "Incomplete", description: "", prompt: " " },
      { id: "valid", name: "Valid", description: "", prompt: "MY_TEMPLATE" },
    ]);
    fs.writeFileSync(oldFile(), original);
    const manager = await import("./system-prompt-manager");
    manager.initializePromptConfiguration();
    expect(manager.getConfiguredTemplates().find(template => template.id === "valid")?.prompt).toBe("MY_TEMPLATE");
    expect(manager.getConfiguredTemplates().some(template => template.id === "empty")).toBe(false);
    expect(read().migration.skippedTemplates).toBe(1);
    expect(fs.readFileSync(oldFile(), "utf8")).toBe(original);
    expect(JSON.parse(fs.readFileSync(legacyFile(), "utf8")).prompts[0].content).toBe("MY_MAIN");
  });
  it("upgrades only the exact known Builder default while preserving user custom instructions", async () => {
    const manager = await import("./system-prompt-manager"), defaults = manager.getPromptDefaults(), current = defaults.templates.find(template => template.id === "default-builder")!.prompt;
    const old = beforeFocus.templates.find(template => template.id === "default-builder")!.prompt.replace("引入新依赖时遵循项目实际依赖清单和既定流程，交接说明新增依赖，不假定技术栈", "引入新依赖时必须在 package.json 中声明，并告知用户安装了哪个包").replace("同类失败反复出现时重新核查前提，向主会话交接真实原因、证据和待决事项；不因固定失败次数创建额外文件。负责实现与适用自验，不以等待验收代替自身验证", "3 次失败写入 escalation.json，附具体失败原因。负责实现与适用自验；需要独立验收时由 Mint 安排，不以等待验收代替自身验证");
    expect((await import("node:crypto")).createHash("sha256").update(old).digest("hex")).toBe(defaults.legacyHashes.BUILDER_BEFORE_RULE_SPLIT);
    write({ version: 2, templates: [{ id: "default-builder", prompt: old }] }); expect(manager.getConfiguredTemplates().find(template => template.id === "default-builder")?.prompt).toBe(current);
    const custom = old + "\nUSER_ADDITIONAL_INSTRUCTIONS"; write({ version: 2, templates: [{ id: "default-builder", prompt: custom }] }); expect(manager.getConfiguredTemplates().find(template => template.id === "default-builder")?.prompt).toBe(custom);
  });
  it.each(["default-builder", "default-evaluator"])("refreshes only the exact prior builtin %s and preserves user edits", async id => {
    const manager = await import("./system-prompt-manager"), previous = beforeFocus.templates.find(template => template.id === id)!, current = manager.getPromptDefaults().templates.find(template => template.id === id)!;
    write({ version: 2, templates: [{ id, prompt: previous.prompt, name: "USER_NAME", description: "USER_DESCRIPTION" }] });
    expect(manager.getConfiguredTemplates().find(template => template.id === id)).toMatchObject({ prompt: current.prompt, name: "USER_NAME", description: "USER_DESCRIPTION", customized: false });
    const custom = previous.prompt + "\nUSER_CUSTOM_CONSTRAINT"; write({ version: 2, templates: [{ id, prompt: custom }] }); expect(manager.getConfiguredTemplates().find(template => template.id === id)).toMatchObject({ prompt: custom, customized: true }); expect(read().templates[0].prompt).toBe(custom);
  });
  it.each([false, true].flatMap(initialized => ["default-builder", "default-evaluator"].map(id => ({ initialized, id }))))("roundtrips an explicit historical $id after migrating other defaults, initialized=$initialized", async ({ initialized, id }) => {
    const manager = await import("./system-prompt-manager"), previous = beforeFocus.templates.find(template => template.id === id)!;
    write({ version: 2, templates: beforeFocus.templates });
    const raw = fs.readFileSync(file(), "utf8"), initial = manager.getConfiguredTemplates().find(template => template.id === id)!;
    expect(initial.prompt).not.toBe(previous.prompt); expect(fs.readFileSync(file(), "utf8")).toBe(raw);
    if (initialized) manager.initializePromptConfiguration();
    const saved = manager.saveConfiguredTemplate(id, { prompt: previous.prompt }, initial.revision);
    expect(saved).toMatchObject({ prompt: previous.prompt, customized: true }); expect(read()).toMatchObject({ defaultUpgrade: 1 });
    expect(read().templates.find((template: { id: string }) => template.id === id).prompt).toBe(previous.prompt);
    const other = manager.getConfiguredTemplates().find(template => template.id !== id)!; expect(other.prompt).toBe(manager.getPromptDefaults().templates.find(template => template.id === other.id)!.prompt); expect(other.customized).toBe(false);
    const next = manager.saveConfiguredTemplate(id, { prompt: previous.prompt }, saved.revision); expect(next).toEqual(saved);
    const committed = fs.readFileSync(file(), "utf8"); manager.initializePromptConfiguration(); expect(fs.readFileSync(file(), "utf8")).toBe(committed);
    vi.resetModules(); const reopened = await import("./system-prompt-manager"); expect(reopened.getConfiguredTemplates().find(template => template.id === id)).toEqual(saved);
  });
  it("commits the default upgrade once with legacy JSON/template backups intact", async () => {
    const manager = await import("./system-prompt-manager");
    writeLegacy({ prompts: [{ id: "builtin-default", content: beforeFocus.rules }], defaultPromptId: "builtin-default" }); fs.writeFileSync(oldFile(), JSON.stringify(beforeFocus.templates));
    const raw = fs.readFileSync(legacyFile(), "utf8"), templatesRaw = fs.readFileSync(oldFile(), "utf8");
    expect(fs.readFileSync(legacyFile(), "utf8")).toBe(raw);
    manager.initializePromptConfiguration(); expect(read()).toMatchObject({ defaultUpgrade: 1 });
    expect(manager.getConfiguredTemplates().map(template => template.prompt)).toEqual(manager.getPromptDefaults().templates.map(template => template.prompt));
    const backup = path.join(root, "config-backups", read().migration.backup); expect(fs.readFileSync(path.join(backup, "system-prompts.json"), "utf8")).toBe(raw); expect(fs.readFileSync(path.join(backup, "agent-templates.json"), "utf8")).toBe(templatesRaw); expect(fs.readFileSync(oldFile(), "utf8")).toBe(templatesRaw);
    const committed = fs.readFileSync(file(), "utf8"); manager.initializePromptConfiguration(); expect(fs.readFileSync(file(), "utf8")).toBe(committed);
  });
  it("preserves custom prefixes and explicit empty main fields through the one-time upgrade", async () => {
    const manager = await import("./system-prompt-manager"), custom = beforeFocus.templates.map(template => ({ ...template, prompt: "USER_PREFIX\n" + template.prompt }));
    write({ version: 2, main: { personality: "", rules: "USER_PREFIX\n" + beforeFocus.rules }, templates: custom, modes: [] });
    manager.initializePromptConfiguration(); expect(read().defaultUpgrade).toBe(1);
    expect(manager.getConfiguredTemplates().map(template => template.prompt)).toEqual(custom.map(template => template.prompt));
  });
  it("preserves explicitly customized legacy templates whose text equals a known old default", async () => {
    const manager = await import("./system-prompt-manager");
    fs.writeFileSync(oldFile(), JSON.stringify(beforeFocus.templates.map(template => ({ ...template, customized: true }))));
    const raw = fs.readFileSync(oldFile(), "utf8");
    for (const previous of beforeFocus.templates) expect(manager.getConfiguredTemplates().find(template => template.id === previous.id)).toMatchObject({ prompt: previous.prompt, customized: true });
    expect(fs.readFileSync(oldFile(), "utf8")).toBe(raw); expect(fs.existsSync(file())).toBe(false);
    manager.initializePromptConfiguration(); expect(read().defaultUpgrade).toBe(1);
    for (const previous of beforeFocus.templates) expect(manager.getConfiguredTemplates().find(template => template.id === previous.id)).toMatchObject({ prompt: previous.prompt, customized: true });
    const backup = path.join(root, "config-backups", read().migration.backup, "agent-templates.json"); expect(fs.readFileSync(backup, "utf8")).toBe(raw);
    vi.resetModules(); const reopened = await import("./system-prompt-manager"); for (const previous of beforeFocus.templates) expect(reopened.getConfiguredTemplates().find(template => template.id === previous.id)?.prompt).toBe(previous.prompt);
  });
});

describe("assembly defaults upgrade", () => {
  it.each(["pending", "edited", "completed"] as const)("preserves explicit choices (%s)", async state => {
    const manager = await import("./system-prompt-manager");
    const defaults = manager.getPromptDefaults();
    const suffix = state === "edited" ? "\nUSER_EDIT" : "";
    const templates = beforeAssembly.templates.map(t => ({ ...t, prompt: t.prompt + suffix, name: "MY_" + t.id }));
    write({ version: 2, ...(state === "completed" ? { defaultUpgrade: 1 } : {}), templates });
    const raw = fs.readFileSync(file(), "utf8");
    const check = () => {
      for (const t of templates) {
        const current = defaults.templates.find(item => item.id === t.id)!;
        expect(manager.getConfiguredTemplates().find(item => item.id === t.id)).toMatchObject({
          name: t.name, prompt: state === "pending" ? current.prompt : t.prompt, customized: state !== "pending",
        });
      }
    };
    check();
    expect(fs.readFileSync(file(), "utf8")).toBe(raw);
    manager.initializePromptConfiguration();
    expect(read().defaultUpgrade).toBe(1);
    check();
    const saved = fs.readFileSync(file(), "utf8");
    manager.initializePromptConfiguration();
    expect(fs.readFileSync(file(), "utf8")).toBe(saved);
  });
});
