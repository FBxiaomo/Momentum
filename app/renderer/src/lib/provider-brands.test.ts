import { expect, it } from "vitest";
import { listPresets } from "@shared/platform-presets";
import { BRAND_BY_PI_ID, modelDisplay, providerBrand, providerDisplayName, providerIcon, providerSelectOptions } from "./provider-brands";

const custom = { id: "custom-1796922317350", presetId: "custom", name: "工作室", model: "proxy/model",
  models: ["proxy/model"], extraModels: [{ id: "proxy/model", name: "My Model" }], apiKey: "", createdAt: 1 };

it("resolves every preset to its local brand artwork, with distinct coding and subscription identities", () => {
  const options = providerSelectOptions();
  expect(options.map(option => option.value)).toEqual(listPresets().map(item => item.id));
  for (const preset of listPresets()) {
    const brand = BRAND_BY_PI_ID.get(preset.id);
    expect(brand?.key).toBe(preset.brandKey);
    const icon = options.find(option => option.value === preset.id)!.icon;
    expect(icon).toBe(brand?.icon);
    expect(icon).toBeTruthy();
    expect(icon).not.toBe(providerIcon(custom));
    expect(icon).not.toMatch(/^https?:/i);
  }
  const icon = (id: string) => BRAND_BY_PI_ID.get(id)!.icon;
  expect(icon("kimi-coding")).not.toBe(icon("moonshotai"));
  expect(icon("openai-codex")).not.toBe(icon("openai"));
  expect(icon("github-copilot")).not.toBe(icon("openai"));
  expect(icon("moonshotai")).toBe(icon("moonshotai-cn"));
});

it.each([
  ["Nvidia", "nvidia"], ["超算互联网Free", "scnet"], ["超算互联网Token Plan", "scnet"],
  ["国家超算互联网", "scnet"], ["Open Design", "opendesign"], ["Open-Design", "opendesign"],
])("preserves the configured name and resolves the logo for %s", (name, key) => {
  const config = { ...custom, name };
  const display = modelDisplay({ current: config.id, configs: { [config.id]: config } },
    { provider: config.id, model: config.model, modelName: "Raw Model" });
  expect(display.label).toBe(name + " / My Model");
  expect(providerBrand(config)?.key).toBe(key);
  expect(display.icon).not.toBe(providerIcon(custom));
});

it("matches complete host suffixes locally and never shows a generated id, secret or path as a missing name", () => {
  const legacy = { ...custom, name: custom.id, baseUrl: "https://account:private@integrate.api.nvidia.com/v1?token=secret" };
  expect(providerDisplayName(legacy)).toBe("NVIDIA");
  expect(providerBrand({ ...legacy, name: "DeepSeek" })?.key).toBe("nvidia");
  expect(providerBrand({ ...legacy, presetId: "openai" })?.key).toBe("openai");
  const unknown = { ...legacy, baseUrl: "https://notnvidia.com/api.scnet.cn?token=secret" };
  expect(providerBrand(unknown)).toBeUndefined();
  expect(providerDisplayName(unknown)).toBe("notnvidia.com");
  expect(providerDisplayName({ ...legacy, baseUrl: "not a url" })).not.toContain("custom-");
  expect(providerDisplayName({ ...custom, id: "A", name: "A" })).toBe("A");
  const removed = modelDisplay(null, { provider: custom.id, model: "physical", modelName: "Saved name" });
  expect(removed.label).not.toContain("custom-");
  expect(removed.model).toBe("Saved name");
});

it.each([
  ["Seed", "seed"], ["ByteDance Seed 2.0", "seed"], ["字节跳动 Seed", "seed"],
  ["OpenCode Zen", "opencode"], ["Open Code Go", "opencode"], ["Grok 4", "xai"], ["Groq", "groq"],
  ["千问", "qwen"], ["通义千问", "qwen"], ["阿里云百炼", "qwen"], ["DashScope", "qwen"],
  ["硅基流动", "siliconcloud"], ["魔搭", "modelscope"], ["腾讯混元", "hunyuan"], ["LM Studio", "lmstudio"],
])("recognizes the configured API name %s offline", (name, key) => {
  const entry = { ...custom, name };
  expect(providerBrand(entry)?.key).toBe(key);
  expect(providerIcon(entry)).not.toBe(providerIcon(custom));
  expect(providerIcon(entry)).not.toMatch(/^https?:/i);
  expect(providerDisplayName(entry)).toBe(name);
});

it.each([
  ["Seed", "https://ark.cn-beijing.volces.com/api/v3", "seed"],
  ["豆包", "https://ark.cn-beijing.volces.com/api/v3", "doubao"],
  ["Grok", "https://ark.cn-beijing.volces.com/api/v3", "volcengine"],
  ["工作室", "opencode.ai/zen/v1", "opencode"],
  ["千问", "https://API.X.AI/v1", "xai"],
  ["工作室", "https://coding.dashscope.aliyuncs.com/v1", "qwen"],
  ["工作室", "https://api.siliconflow.cn/v1", "siliconcloud"],
  ["工作室", "https://demo.openai.azure.com", "azure"],
  ["Seedling", "https://notopencode.ai/api.x.ai?brand=qwen", undefined],
])("selects the appropriate mark for %s at %s", (name, baseUrl, key) => {
  expect(providerBrand({ ...custom, name, baseUrl })?.key).toBe(key);
});
