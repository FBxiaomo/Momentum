import { uiText } from "./i18n";
/**
 * 供应商品牌图标映射 — 品牌 key → 展示信息（名称/中文名/图标）。
 *
 * 品牌与接入点的归属关系在 shared/platform-presets.ts 的 brandKey 字段（唯一权威表），
 * 本文件只提供品牌图标资产与派生查询（BRAND_BY_PI_ID / providerSelectOptions）。
 * 原有品牌 PNG 来自 Proma。新增标识来源见 assets/providers/SOURCES.md。
 */

import anthropicIcon from "../assets/providers/anthropic.svg";
import codexIcon from "../assets/providers/codex.svg";
import kimiIcon from "../assets/providers/kimi.svg";
import openaiIcon from "../assets/providers/openai.png";
import deepseekIcon from "../assets/providers/deepseek.png";
import geminiIcon from "../assets/providers/gemini.png";
import moonshotIcon from "../assets/providers/moonshot.png";
import zhipuIcon from "../assets/providers/zhipu.png";
import minimaxIcon from "../assets/providers/minimax.png";
import qwenIcon from "../assets/providers/qwen-color.svg";
import xiaomiIcon from "../assets/providers/xiaomi.png";
import grokIcon from "../assets/providers/grok.svg";
import opencodeIcon from "../assets/providers/opencode.svg";
import githubCopilotIcon from "../assets/providers/copilot.svg";
// OpenRouter 官方 wordmark 的**图标部分**（用户提供的 openrouter-light.svg 裁出）：
// 原图是 1607×294 的横版（图标 + 文字），这里只保留左侧紫色 glyph（#7624F4）并按实测 bbox
// 收成 395×395 的正方形 viewBox（内容占 92.6% 宽，与 deepseek 94.5% / claude 89.5% 同一惯例）
import openrouterIcon from "../assets/providers/openrouter.svg";
import nvidiaIcon from "../assets/providers/nvidia.svg";
import scnetIcon from "../assets/providers/scnet.png";
import openDesignIcon from "../assets/providers/open-design.svg";
import seedIcon from "../assets/providers/seed.png";
import doubaoIcon from "../assets/providers/doubao-color.svg";
import volcengineIcon from "../assets/providers/volcengine-color.svg";
import siliconcloudIcon from "../assets/providers/siliconcloud-color.svg";
import modelscopeIcon from "../assets/providers/modelscope-color.svg";
import hunyuanIcon from "../assets/providers/hunyuan-color.svg";
import wenxinIcon from "../assets/providers/wenxin-color.svg";
import sparkIcon from "../assets/providers/spark-color.svg";
import stepfunIcon from "../assets/providers/stepfun-color.svg";
import longcatIcon from "../assets/providers/longcat-color.svg";
import baichuanIcon from "../assets/providers/baichuan-color.svg";
import mistralIcon from "../assets/providers/mistral-color.svg";
import cohereIcon from "../assets/providers/cohere-color.svg";
import groqIcon from "../assets/providers/groq.svg";
import perplexityIcon from "../assets/providers/perplexity-color.svg";
import togetherIcon from "../assets/providers/together-color.svg";
import fireworksIcon from "../assets/providers/fireworks-color.svg";
import cerebrasIcon from "../assets/providers/cerebras-color.svg";
import huggingfaceIcon from "../assets/providers/huggingface-color.svg";
import azureIcon from "../assets/providers/azure-color.svg";
import aihubmixIcon from "../assets/providers/aihubmix-color.svg";
import ollamaIcon from "../assets/providers/ollama.svg";
import lmstudioIcon from "../assets/providers/lmstudio.svg";
import customIcon from "../assets/providers/custom.svg";
import { getPreset, listPresets, normalizeExtraModels, type ApiProvidersData, type ProviderConfig } from "@shared/platform-presets";

export interface ProviderBrand {
  /** 品牌 key(与 platform-presets.brandKey 对应) */
  key: string;
  /** 显示名 */
  name: string;
  /** 中文名(有则显示在括号) */
  cnName?: string;
  icon: string;
}

/** 同一品牌的多个接入点共用图标，显示名始终以用户的配置为准。 */
const BRANDS: ProviderBrand[] = [
  { key: "anthropic", name: "Anthropic", cnName: "Claude", icon: anthropicIcon },
  { key: "openai",    name: "OpenAI",    icon: openaiIcon },
  { key: "deepseek",  name: "DeepSeek",  get cnName() { return uiText("ui.provider-brands.deepseek"); }, icon: deepseekIcon },
  { key: "google",    name: "Google Gemini", get cnName() { return uiText("ui.provider-brands.google"); }, icon: geminiIcon },
  { key: "kimi",      name: "Kimi",      icon: kimiIcon },
  { key: "moonshot",  name: "Moonshot AI", get cnName() { return uiText("ui.provider-brands.moonshotAi"); }, icon: moonshotIcon },
  { key: "zai",       get name() { return uiText("ui.provider-brands.zhipu"); },       cnName: "Z.AI",    icon: zhipuIcon },
  { key: "minimax",   name: "MiniMax",   get cnName() { return uiText("ui.provider-brands.minimax"); }, icon: minimaxIcon },
  { key: "qwen",      get name() { return uiText("ui.provider-brands.qwen"); },   get cnName() { return uiText("ui.provider-brands.alibabaCloud"); },   icon: qwenIcon },
  { key: "xiaomi",    get name() { return uiText("ui.provider-brands.xiaomiMimo"); }, get cnName() { return uiText("ui.provider-brands.xiaomi"); },     icon: xiaomiIcon },
  { key: "xai",       name: "xAI",       cnName: "Grok",     icon: grokIcon },
  { key: "codex",     name: "OpenAI Codex", icon: codexIcon },
  { key: "opencode",  name: "OpenCode",  get cnName() { return uiText("ui.provider-brands.gateway"); },     icon: opencodeIcon },
  { key: "githubcopilot", name: "GitHub Copilot", icon: githubCopilotIcon },
  { key: "openrouter",    name: "OpenRouter",     icon: openrouterIcon },
  { key: "nvidia", name: "NVIDIA", icon: nvidiaIcon },
  { key: "scnet", name: "SCNet", icon: scnetIcon },
  { key: "opendesign", name: "OpenDesign", icon: openDesignIcon },
  { key: "seed", name: "Seed", icon: seedIcon },
  { key: "doubao", name: "Doubao", icon: doubaoIcon },
  { key: "volcengine", name: "Volcengine", icon: volcengineIcon },
  { key: "siliconcloud", name: "SiliconFlow", icon: siliconcloudIcon },
  { key: "modelscope", name: "ModelScope", icon: modelscopeIcon },
  { key: "hunyuan", name: "Hunyuan", icon: hunyuanIcon },
  { key: "wenxin", name: "ERNIE", icon: wenxinIcon },
  { key: "spark", name: "Spark", icon: sparkIcon },
  { key: "stepfun", name: "StepFun", icon: stepfunIcon },
  { key: "longcat", name: "LongCat", icon: longcatIcon },
  { key: "baichuan", name: "Baichuan", icon: baichuanIcon },
  { key: "mistral", name: "Mistral AI", icon: mistralIcon },
  { key: "cohere", name: "Cohere", icon: cohereIcon },
  { key: "groq", name: "Groq", icon: groqIcon },
  { key: "perplexity", name: "Perplexity", icon: perplexityIcon },
  { key: "together", name: "Together AI", icon: togetherIcon },
  { key: "fireworks", name: "Fireworks AI", icon: fireworksIcon },
  { key: "cerebras", name: "Cerebras", icon: cerebrasIcon },
  { key: "huggingface", name: "Hugging Face", icon: huggingfaceIcon },
  { key: "azure", name: "Azure OpenAI", icon: azureIcon },
  { key: "aihubmix", name: "AiHubMix", icon: aihubmixIcon },
  { key: "ollama", name: "Ollama", icon: ollamaIcon },
  { key: "lmstudio", name: "LM Studio", icon: lmstudioIcon },
];

const BRAND_BY_KEY: Map<string, ProviderBrand> = new Map(BRANDS.map((b) => [b.key, b]));

/** pi provider id → 品牌(查找用;从 platform-presets 表的 brandKey 派生,唯一权威表) */
export const BRAND_BY_PI_ID: Map<string, ProviderBrand> = new Map(
  listPresets().flatMap((p) => {
    const brand = BRAND_BY_KEY.get(p.brandKey);
    return brand ? [[p.id, brand] as [string, ProviderBrand]] : [];
  }),
);

// 仅比较主机名的完整域名后缀。绝不请求配置地址，也不把密钥、路径或查询串交给图标服务。
const customBrands: [string, string[], RegExp][] = [
  ["seed", ["seed.bytedance.com"], /^(?:bytedance|字节跳动|字节|豆包|doubao)?seed(?:$|[^a-z]|api|pro|lite|code|token|ance|ream|chat|model)/u],
  ["doubao", ["doubao.com"], /^(?:豆包|doubao)/u],
  ["volcengine", ["volces.com", "volcengine.com", "bytepluses.com"], /^(?:火山引擎|火山方舟|volcengine|byteplus)/u],
  ["siliconcloud", ["siliconflow.cn", "siliconflow.com"], /^(?:siliconflow|siliconcloud|硅基流动)/u],
  ["modelscope", ["modelscope.cn", "modelscope.ai"], /^(?:modelscope|魔搭)/u],
  ["hunyuan", ["hunyuan.cloud.tencent.com", "hunyuan.tencentcloudapi.com"], /^(?:(?:腾讯)?混元|(?:tencent)?hunyuan)/u],
  ["wenxin", ["qianfan.baidubce.com"], /^(?:(?:百度)?(?:千帆|文心)|ernie|qianfan)/u],
  ["spark", ["xf-yun.com", "xfyun.cn"], /^(?:(?:科大)?讯飞|星火|iflytekspark|spark(?:desk|$))/u],
  ["stepfun", ["stepfun.com", "stepfun.ai"], /^(?:stepfun|阶跃星辰)/u],
  ["longcat", ["longcat.chat"], /^(?:longcat|美团龙猫)/u],
  ["baichuan", ["baichuan-ai.com"], /^(?:baichuan|百川智能)/u],
  ["mistral", ["mistral.ai"], /^(?:mistral|codestral)/u],
  ["cohere", ["cohere.com", "cohere.ai"], /^cohere/u],
  ["groq", ["groq.com"], /^groq/u],
  ["perplexity", ["perplexity.ai"], /^perplexity/u],
  ["together", ["together.xyz", "together.ai"], /^together(?:ai|$)/u],
  ["fireworks", ["fireworks.ai"], /^fireworks/u],
  ["cerebras", ["cerebras.ai"], /^cerebras/u],
  ["huggingface", ["huggingface.co", "huggingface.cloud"], /^huggingface/u],
  ["azure", ["openai.azure.com", "services.ai.azure.com", "inference.ai.azure.com"], /^(?:(?:microsoft)?azure|微软azure)/u],
  ["aihubmix", ["aihubmix.com"], /^aihubmix/u],
  ["ollama", ["ollama.com"], /^ollama/u],
  ["lmstudio", ["lmstudio.ai"], /^lmstudio/u],
  ["nvidia", ["nvidia.com"], /^(?:nvidia|英伟达)/u],
  ["scnet", ["scnet.cn", "isc.net.cn"], /^(?:scnet|(?:国家)?超算互联网)/u],
  ["opendesign", ["open-design.ai"], /^opendesign/u],
  ["anthropic", ["anthropic.com"], /^(?:anthropic|claude)/u],
  ["openai", ["openai.com"], /^openai(?!compatible|兼容)/u],
  ["deepseek", ["deepseek.com"], /^(?:deepseek|深度求索)/u],
  ["google", ["generativelanguage.googleapis.com"], /^(?:google)?gemini/u],
  ["kimi", ["kimi.com"], /^kimi/u],
  ["moonshot", ["moonshot.ai", "moonshot.cn"], /^(?:moonshot|月之暗面)/u],
  ["zai", ["bigmodel.cn", "z.ai"], /^(?:zai|智谱|glm)/u],
  ["minimax", ["minimax.io", "minimax.chat", "minimaxi.com"], /^minimax/u],
  ["qwen", ["dashscope.aliyuncs.com", "dashscope-intl.aliyuncs.com", "dashscope-us.aliyuncs.com", "qwen.ai", "qwen.com", "bailian.aliyuncs.com"], /^(?:(?:阿里云?)?(?:通义千问|千问|百炼|qwen|dashscope)|bailian)/u],
  ["xiaomi", ["xiaomimimo.com"], /^(?:xiaomi|小米|mimo)/u],
  ["xai", ["x.ai", "grok.com"], /^(?:xai|grok)/u],
  ["opencode", ["opencode.ai"], /^opencode/u],
  ["githubcopilot", ["githubcopilot.com"], /^githubcopilot/u],
  ["openrouter", ["openrouter.ai"], /^openrouter/u],
];

type ProviderIdentity = Pick<ProviderConfig, "presetId" | "name" | "baseUrl">;

function providerHost(config: ProviderIdentity) {
  const raw = config.baseUrl?.trim();
  if (!raw) return "";
  const address = /^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(raw) ? "https://" + raw : raw;
  const url = URL.canParse(address) ? new URL(address) : undefined;
  return url && ["http:", "https:"].includes(url.protocol) ? url.hostname.toLowerCase().replace(/\.$/, "") : "";
}

export function providerBrand(config: ProviderIdentity): ProviderBrand | undefined {
  const preset = BRAND_BY_PI_ID.get(config.presetId);
  if (preset) return preset;
  const host = providerHost(config);
  const name = config.name.toLowerCase().replace(/[\s._-]/gu, "");
  const byHost = customBrands.find(([, domains]) => domains.some(domain => host === domain || host.endsWith("." + domain)));
  if (byHost && byHost[0] !== "volcengine") return BRAND_BY_KEY.get(byHost[0]);
  // 方舟同时提供 Seed 和豆包，允许用显式品牌名细分。
  const byName = customBrands.find(([, , pattern]) => pattern.test(name));
  const family = byName?.[0] === "seed" || byName?.[0] === "doubao";
  const match = byHost && !family ? byHost : byName;
  return match ? BRAND_BY_KEY.get(match[0]) : undefined;
}

export function providerIcon(config: ProviderIdentity): string {
  return providerBrand(config)?.icon ?? customIcon;
}

// 旧配置没有保存名称时，原生配置层会把内部 ID 放进 name。
export function providerDisplayName(config: ProviderIdentity & Pick<ProviderConfig, "id">): string {
  const name = config.name.trim();
  const generated = name === config.id && (/^custom-/i.test(name) || !!getPreset(name));
  if (name && !generated) return name;
  return getPreset(config.presetId)?.label || providerBrand(config)?.name || providerHost(config) ||
    uiText("ui.ProviderSettings.customProvider");
}

const monoIcons = new Set([openDesignIcon, anthropicIcon, githubCopilotIcon, opencodeIcon, grokIcon, groqIcon, ollamaIcon, lmstudioIcon]);

/** 直接使用品牌源文件，按原图前景色选择底色。打包后资源名可能已转成 data URL。 */
export function providerIconSurface(icon: string) {
  if (icon === kimiIcon) return "ink";
  if (monoIcons.has(icon)) return "mono";
  if (icon === longcatIcon || icon === cerebrasIcon) return "contrast";
  if (icon === seedIcon || icon === qwenIcon || icon === modelscopeIcon || icon === siliconcloudIcon || icon === fireworksIcon) return "vivid";
  if (icon === scnetIcon) return "wide";
  return undefined;
}

/** 路由标识只参与查找。供应商已移除时也不在历史消息里暴露内部配置 ID。 */
export function modelDisplay(data: ApiProvidersData | null, item: {
  provider: string; model: string; modelName?: string;
}) {
  const config = data?.configs[item.provider];
  const brand = config ? providerBrand(config) : BRAND_BY_PI_ID.get(item.provider);
  const provider = config ? providerDisplayName(config) : getPreset(item.provider)?.label || brand?.name || uiText("pi.unavailable");
  const extra = normalizeExtraModels(config?.extraModels).find(model => model.id === item.model);
  const model = extra?.name && extra.name !== item.model ? extra.name : item.modelName?.trim() || item.model;
  return { provider, model, icon: brand?.icon ?? customIcon, label: provider + " / " + model };
}

export function providerSelectOptions(): Array<{ value: string; label: string; icon: string }> {
  return listPresets().map((p) => ({
    value: p.id,
    label: p.label,
    icon: BRAND_BY_KEY.get(p.brandKey)?.icon ?? customIcon,
  }));
}
