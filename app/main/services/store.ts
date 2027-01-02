import { assertSupportedEmVersion, validateEmSettings } from "./protected-em-settings";
import { readPredictionModel, type PredictionModel } from "../../shared/composer-prediction";
import { readPerformanceMode, type PerformanceMode } from "../../shared/performance-profile";
import { parseMemorySettings, type MemorySettings } from "../../shared/memory";
import type {ProjectRuleOwnership} from "./project-rule-files";
import { parseNativeAiSettings, type NativeAiSettings } from "../../shared/native-ai";
import { readNotificationSound, readNotificationTurnMode, type NotificationSound, type NotificationTurnMode } from "../../shared/notifications";
import { normalizeSeasonalMoments, type SeasonalMomentsSettings } from "../../shared/seasonal-moments";
import fs from "fs";
import { normalizeUiLanguage, type UiLanguage } from "../../shared/i18n/locale";
import path from "path";
import type { ProviderConfig, ApiProvidersData } from "../../shared/platform-presets";
import { resolveHome, emHome } from "../utils/paths";
import { dropLegacyEncryptedApiKeys, dropLegacyEncryptedProviderKeys } from "./settings-legacy";
import { LEGACY_PERMISSION_MODE_ALIASES, type PermissionMode } from "./permission/execution-context";
import { lockConfigDirectory } from "./native-config-storage";
import {
  ConfigProtectionError, inspectProtectedJson, listRecoveryPoints, readProtectedJsonOrThrow,
  recoverProtectedJson, writeProtectedJson, type ProtectedJsonOptions, type RecoverySource,
} from "./config-protection";
import { hasWebFetchKey, type WebAccessChange, type WebAccessSettings } from "../../shared/web-access";
import { EM_PATH, SETTINGS_FIELDS, PROJECTED_FIELDS, WEB_ACCESS_KEY_PATHS, apiKeysFromDisk, readWebAccessSettings, applyApiKeysToDisk, deletePath, flattenEmSettings, getPath, setPath } from "./em-settings-schema";

/** 读取默认权限模式并兼容旧值（`restricted` / `sandbox` → `readonly`）。 */
function normalizeStoredPermissionMode(raw: unknown): PermissionMode {
  if (raw === "auto-review" || raw === "auto_review") return "auto-review";
  if (raw === "full" || raw === "readonly" || raw === "standard") return raw;
  return typeof raw === "string" ? (LEGACY_PERMISSION_MODE_ALIASES[raw] ?? "standard") : "standard";
}

export const DATA_DIR = emHome();

// ── 多平台 API 供应商配置 ──────────────────────
// 类型定义见 app/shared/platform-presets.ts

export type { ProviderConfig, ApiProvidersData };

// ───────────────────────────────────────────────

interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  lastOpenedAt: string;
  status: "setup" | "development" | "completed";
  description: string;
  creationKind?: "blank";
  /** 新空项目创建时的自动记录选择；导入已有目录不自动接管旧记录。 */
  autoMemoryRecords?: boolean;
  creationRules?:ProjectRuleOwnership;
}

export interface Settings {
  nativeAi?: NativeAiSettings;
  uiLanguage?: UiLanguage;
  /** Hide the close-to-tray notice after the user explicitly acknowledges it. */
  closeToTrayNoticeDismissed?: boolean;
  nativeConfigMigration?: { migratedAt: string; duplicateConfigIds: string[] };
  defaultProjectDir: string;
  model?: string;
  availableModels?: string[];
  apiKeys?: Record<string, string>;
  /** 允许 AI 在会话中写 managed skill 区（manage_skill 工具注册开关，D8 默认关闭） */
  manageSkillEnabled?: boolean;
  /** 记忆总开关、后台整理开关与最近一次开启的捕获边界。 */
  memory?: MemorySettings;
  /** 发现外部生态 skill 目录（~/.claude/skills、<p>/.github/skills 等，只读发现，默认开启） */
  importExternalSkills?: boolean;
  /** 轮次完成通知时机：始终 / 仅在窗口未聚焦时 / 关闭 */
  notificationTurnComplete?: NotificationTurnMode;
  /** 扩展需要用户批准工具或命令时提醒 */
  notificationPermission?: boolean;
  /** Agent 提问或等待补充信息时提醒 */
  notificationQuestion?: boolean;
  /** 通知提示音音色（none = 不播放） */
  notificationSound?: NotificationSound;
  lastProjectId?: string;
  setupComplete?: boolean;
  /** 全局聊天思考等级(仅作为新聊天会话的初始默认,不控制 agent/task) */
  chatThinkingLevel?: string;
  /** 全局默认权限模式(仅作为新聊天会话的初始默认,可临时切回) */
  chatPermissionMode?: PermissionMode;
  /**
   * Linux 兜底：关闭沙盒运行（系统依赖 bwrap/socat/rg 装不上时的逃生通道）。
   * 政策：优先引导安装依赖，实在装不了才用它；仅 Linux 生效，见 sandbox/manager.isSandboxBypassed。
   */
  sandboxDisabled?: boolean;
  /** 对话区宽度模式:compact=默认缩进(139px)/wide=宽松(32px) */
  chatWidth?: "compact" | "wide";
  /** 运行期性能模式（auto 自动按物理内存识别 / lite / balanced / full） */
  performanceMode?: PerformanceMode;
  /** 旧版聊天字号级别(1-6,默认 3;仅兼容读取,新版本用 chatFontScale) */
  chatFontLevel?: number;
  /** 聊天字号缩放系数(0.9-1.3,默认 1):消息内容字号 */
  chatFontScale?: number;
  /** UI 界面字号缩放系数(0.9-1.3,默认 1) */
  uiFontScale?: number;
  composerPredictions?: boolean;
  composerPredictionModel?: PredictionModel;
  /** 实验室:新版页面(柔和圆角层级、胶囊主按钮、细描边) */
  labsNewUi?: boolean;
  /** 实验室:Mlin 岁时彩蛋(季节、节气、节日桌面小景) */
  labsSeasonalMoments?: SeasonalMomentsSettings;
  /** 光效颜色模式:单色(solid)/多色(multi) */
  glowColorMode?: "solid" | "multi";
  /** 光效单色(亮色模式) */
  glowColorLight?: string;
  /** 光效单色(暗色模式) */
  glowColorDark?: string;
  /** 多色流光分组(亮色模式;最多 5 组,单次启用一组) */
  glowGroupsLight?: GlowColorGroup[];
  /** 多色流光分组(暗色模式) */
  glowGroupsDark?: GlowColorGroup[];
  /** 当前启用的流光分组 id(亮色模式) */
  activeGlowGroupLight?: string;
  /** 当前启用的流光分组 id(暗色模式) */
  activeGlowGroupDark?: string;
  /** Mint 状态文本样式:单色/流光 */
  statusTextStyle?: "solid" | "shimmer";
  statusColorLight?: string;
  statusColorDark?: string;
  /** 状态流光分组(亮色模式;内置「默认」不可删 + 自定义 ≤4) */
  statusTextGroupsLight?: GlowColorGroup[];
  /** 状态流光分组(暗色模式) */
  statusTextGroupsDark?: GlowColorGroup[];
  /** 当前启用的状态流光分组 id(亮色模式) */
  activeStatusGroupLight?: string;
  /** 当前启用的状态流光分组 id(暗色模式) */
  activeStatusGroupDark?: string;
  apiProviders?: ApiProvidersData;
  /** extraModels 参数显式化迁移已完成(一次性;标记后新条目不再按旧逻辑推断参数) */
  modelParamsMigrated?: boolean;
  /** 模型身份迁移已完成(一次性:旧 id=显示名 + alias=请求标识 → 新 id=请求标识 + name=显示名) */
  modelIdentityMigrated?: boolean;
  /**
   * 手机 App 通道（47778 加密 WS）开关。默认开启——老用户机器上已有配对设备，
   * 默认关掉会表现为「手机突然连不上」。关闭时真正 close 监听，端口被释放。
   */
  mobileAppEnabled?: boolean;
  /** 是否已关闭或使用过连接手机指引。 */
  mobileConnectionGuideDismissed?: boolean;
  /** 手机 App 通道端口（默认 47778）。改端口后已配对的手机会连不上，需要重新配对。 */
  mobileAppPort?: number;
  /** 手机浏览器访问：静态 HTTP 服务开关（默认关闭，C5） */
  mobileWebEnabled?: boolean;
  /** 手机浏览器访问：HTTP 服务端口（默认 47779，范围 1024-65535，C5） */
  mobileWebPort?: number;
  /**
   * 微信 ClawBot 通道开关。默认关闭——它会把本机 Agent 的完整工具能力暴露到微信，
   * 属于「用户显式开启才生效」的能力。
   */
  wechatEnabled?: boolean;
  /** 微信消息默认投递到的项目 ID；为空时回落到当前打开的项目。 */
  wechatProjectId?: string;
}

/** 多色流光分组:一组命名色彩组合 */
export interface GlowColorGroup {
  id: string;
  name: string;
  colors: string[];
  /** 内置默认组标记(不可删除) */
  isBuiltin?: boolean;
}

/** 内置默认组 id(亮/暗各一) */
export const BUILTIN_GLOW_GROUP_LIGHT_ID = "glow-builtin-light";
export const BUILTIN_GLOW_GROUP_DARK_ID = "glow-builtin-dark";
/** 内置默认状态流光组 id(亮/暗各一) */
export const BUILTIN_STATUS_GROUP_LIGHT_ID = "status-builtin-light";
export const BUILTIN_STATUS_GROUP_DARK_ID = "status-builtin-dark";

/** 内置默认光效组(代码常量,不落盘;原状态栏流光配色,光效功能前方案) */
export const BUILTIN_GLOW_GROUPS = {
  light: { id: BUILTIN_GLOW_GROUP_LIGHT_ID, name: "默认", colors: ["#16a34a", "#22c55e", "#eab308", "#facc15", "#4ade80"], isBuiltin: true },
  dark: { id: BUILTIN_GLOW_GROUP_DARK_ID, name: "默认", colors: ["#818cf8", "#a78bfa", "#f472b6", "#c084fc", "#6366f1"], isBuiltin: true },
} as const satisfies Record<string, GlowColorGroup>;

/** 内置默认状态流光组(代码常量,不落盘) */
export const BUILTIN_STATUS_GROUPS = {
  light: { id: BUILTIN_STATUS_GROUP_LIGHT_ID, name: "默认", colors: ["#16a34a", "#22c55e", "#eab308", "#facc15", "#4ade80"], isBuiltin: true },
  dark: { id: BUILTIN_STATUS_GROUP_DARK_ID, name: "默认", colors: ["#818cf8", "#a78bfa", "#f472b6", "#c084fc", "#6366f1"], isBuiltin: true },
} as const satisfies Record<string, GlowColorGroup>;

/** 第一版环绕流光配色(自定义 1 预置组):亮=主题绿 #16a34a / 暗=浅灰 #cccccc(旧暗色 accent,黑灰科技感) */
export const V1_GLOW_GROUPS = {
  light: { id: "glow-custom-v1", name: "自定义 1", colors: ["#16a34a"] },
  dark: { id: "glow-custom-v1-dark", name: "自定义 1", colors: ["#cccccc"] },
} as const satisfies Record<string, GlowColorGroup>;

/**
 * 合并分组:内置组(代码常量) + 文件自定义组。
 * 无自定义组时可选预置 v1 组(光效专属「自定义 1」);active 失效时回退内置组。
 */
export function mergeGlowGroups(
  builtin: GlowColorGroup,
  saved: GlowColorGroup[] | undefined,
  activeKey: string | undefined,
  v1?: GlowColorGroup
): { groups: GlowColorGroup[]; activeId: string } {
  const groups = [builtin, ...(saved && saved.length > 0 ? saved : v1 ? [v1] : [])];
  const activeId = activeKey && groups.some((g) => g.id === activeKey) ? activeKey : builtin.id;
  return { groups, activeId };
}

const EM_DEFAULTS = {
  setupComplete: false,
  defaultProjectDir: "~/MomentumProject",
  sandboxDisabled: false,
};

/**
 * 已下线功能在 em-settings.json 里的落盘残留。
 *
 * 功能移除时只删了代码：本文件写入走「先读旧文件、再覆盖已知字段」（见 writeEmSettings），
 * 未知字段会被原样带下去，于是这些字段在磁盘上一直存活，且全仓（含 origin/main）零引用。
 * 逐组依据（各组均已按「全仓 + origin/main 零引用、且功能实现本身已删除」核实）：
 * `builtinTools` 能力判据只看 key、`showThinking`/`showToolUse` 显示开关移除、
 * `terminalFontSize` 是 xterm 残留、`context1M` 废弃、旧字号四项与旧光效六项分别由
 * chatFontScale / glowGroups 取代、多 Agent 分组五项对应实现已全删。
 * 写入时统一剔除——用户升级后随首次保存设置自动清干净。
 */
const OBSOLETE_EM_FIELDS = [
  "builtinTools", "showThinking", "showToolUse", "terminalFontSize", "claudePath", "context1M",
  "chatFontSize", "chatListFontSize", "chatBubbleFontSize", "chatDetailFontSize",
  "glowThickness", "glowSpeed", "glowTailWidth", "glowTravel", "glowOrbitFade", "glowOrbitBlur", "appearance.glow.effect",
  "maxGroupAgents", "groupForwardStrategy", "groupInjectMode", "maxForwardDepth", "groupPresets",
  // 上下文压缩已改为固定策略：旧阈值与「先询问/自动」模式不再读取
  "contextThreshold", "autoCompactAtThreshold", "session.compactThreshold", "session.autoCompactAtThreshold",
];

/**
 * 与原写入语义一致：undefined / 空字符串 / 空数组视为「无值」，不覆盖磁盘既有值。
 *
 * ⚠️ `GROUP_ARRAY_KEYS` 那四个分组数组**不适用**——它们的空数组是「用户把自定义组全删了」
 * 这一有效状态，跳过写入会让磁盘上的旧分组在下次启动复活（见 `writeEmSettings`）。
 */
const isEmptyValue = (value: unknown): boolean =>
  value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

/** 这四个是「内置组 + 自定义组」的合并结果，落盘只保留自定义组（内置组是代码常量，防误改）。 */
const GROUP_ARRAY_KEYS = new Set(["glowGroupsLight", "glowGroupsDark", "statusTextGroupsLight", "statusTextGroupsDark"]);

type NativeSettingsView = Pick<Settings, "apiProviders" | "chatThinkingLevel" | "model" | "availableModels">;
const nativeViews = new Map<string, () => NativeSettingsView>();
export function registerNativeSettingsView(dataDir: string, read: () => NativeSettingsView): void {
  nativeViews.set(dataDir, read);
}

export function readPerformanceModeFast(baseDir?: string): PerformanceMode {
  try {
    const filePath = path.join(baseDir ?? DATA_DIR, "em-settings.json");
    if (!fs.existsSync(filePath)) return "auto";
    const text = fs.readFileSync(filePath, "utf-8");
    const data: unknown = JSON.parse(text);
    if (!isRecord(data)) return "auto";
    assertSupportedEmVersion(data, filePath);
    return readPerformanceMode(getPath(data, EM_PATH.appearancePerformanceMode) ?? data.performanceMode);
  } catch {
    // 性能巡检不是配置消费方；损坏由正式读写入口阻断并报告，巡检不抛未捕获异常。
    return "auto";
  }
}

interface FileJsonCacheEntry {
  fingerprint: string;
  text: string;
}
const fileJsonCache = new Map<string, FileJsonCacheEntry>();
const MAX_JSON_CACHE_FILES = 32;

function fileFingerprint(filePath: string): string | null {
  try {
    const st = fs.statSync(filePath, { bigint: true });
    return `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
  } catch {
    return null;
  }
}

function readProtectedCached<T>(filePath: string, options: ProtectedJsonOptions<T>): T {
  const fp = fileFingerprint(filePath);
  if (!fp) {
    fileJsonCache.delete(filePath);
    return readProtectedJsonOrThrow(filePath, options);
  }
  const hit = fileJsonCache.get(filePath);
  if (hit?.fingerprint === fp) return JSON.parse(hit.text) as T;
  const result = inspectProtectedJson(filePath, options);
  if (!result.ok) { fileJsonCache.delete(filePath); throw result.error; }
  if (result.state === "missing") { fileJsonCache.delete(filePath); return result.value as T; }
  if (!hit && fileJsonCache.size >= MAX_JSON_CACHE_FILES) {
    const oldest = fileJsonCache.keys().next().value;
    if (oldest !== undefined) fileJsonCache.delete(oldest);
  }
  fileJsonCache.set(filePath, { fingerprint: fileFingerprint(filePath) ?? fp, text: result.raw });
  return result.value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isValidProjectEntry(item: unknown): item is Project {
  return isRecord(item) && typeof item.id === "string" && typeof item.path === "string";
}

export class Store {
  private dataDir: string;
  private projectsPath: string;
  private emSettingsPath: string;
  constructor(baseDir?: string) {
    this.dataDir = baseDir ?? DATA_DIR;
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.projectsPath = path.join(this.dataDir, "projects.json");
    this.emSettingsPath = path.join(this.dataDir, "em-settings.json");
    this.ensureFiles();
  }

  getDataDir(): string { return this.dataDir; }

  getPerformanceMode(): PerformanceMode { return readPerformanceModeFast(this.dataDir); }

  private projectsOptions(): ProtectedJsonOptions<{ projects: Project[] }> {
    return {
      dataDir: this.dataDir,
      fallback: () => ({ projects: [] }),
      validate: (value) => {
        if (!isRecord(value) || !Array.isArray(value.projects) || !value.projects.every(isValidProjectEntry)) return undefined;
        return value as unknown as { projects: Project[] };
      },
    };
  }

  private emSettingsOptions(): ProtectedJsonOptions<Record<string, unknown>> {
    return {
      dataDir: this.dataDir,
      fallback: () => ({ ...EM_DEFAULTS }),
      validate: validateEmSettings(this.emSettingsPath),
    };
  }

  private ensureFiles(): void {
    // 快路径：文件都在时不加锁；损坏文件交给读取/写入保护处理，这里绝不重建覆盖。
    if (fs.existsSync(this.projectsPath) && fs.existsSync(this.emSettingsPath)) return;
    const release = lockConfigDirectory(this.dataDir);
    try {
      // 锁内复查（两个进程同时构造时避免 TOCTOU）；仅 ENOENT 可初建，EACCES 等异常不能当缺失覆盖。
      if (this.isMissingOnDisk(this.projectsPath)) {
        writeProtectedJson(this.projectsPath, { projects: [] }, this.projectsOptions());
      }
      if (this.isMissingOnDisk(this.emSettingsPath)) {
        writeProtectedJson(this.emSettingsPath, { ...EM_DEFAULTS }, this.emSettingsOptions());
      }
    } finally { release(); }
  }

  private isMissingOnDisk(filePath: string): boolean {
    try { fs.accessSync(filePath); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
  }

  getProjects(): Project[] {
    // 快路径保留原指纹缓存（缓存内只存已校验过的合法原文）；未命中或文件变化时走完整保护检查。
    const data = readProtectedCached(this.projectsPath, this.projectsOptions()) as { projects: Project[] };
    return data.projects.map((project) => ({ ...project }));
  }

  saveProjects(projects: Project[]): void {
    const release = lockConfigDirectory(this.dataDir);
    try {
      // 保留 projects.json 顶层的未知字段，仅替换 projects 数组（先用严格校验读一次，杜绝损坏原件被当作普通对象写回）。
      const current = readProtectedJsonOrThrow(this.projectsPath, this.projectsOptions()) as unknown as Record<string, unknown>;
      const next = { ...current, projects };
      if (!projects.every(isValidProjectEntry)) {
        throw new ConfigProtectionError("invalid_structure", this.projectsPath, "待保存的项目记录缺少 id 或 path");
      }
      writeProtectedJson(this.projectsPath, next, this.projectsOptions());
    } finally { release(); }
  }

  updateProject(id: string, patch: { name?: string; path?: string }): Project | undefined {
    const projects = this.getProjects();
    const idx = projects.findIndex((p) => p.id === id);
    const current = idx === -1 ? undefined : projects[idx];
    if (!current) return undefined;
    const updated: Project = { ...current, ...patch, lastOpenedAt: new Date().toISOString() };
    projects[idx] = updated;
    this.saveProjects(projects);
    return updated;
  }

  getWebAccessSettings(): WebAccessSettings {
    return readWebAccessSettings(this.readEmSettings());
  }

  updateWebAccessSettings(change: WebAccessChange): { settings: WebAccessSettings; availabilityChanged: boolean } {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data = readProtectedJsonOrThrow(this.emSettingsPath, this.emSettingsOptions());
      const previous = readWebAccessSettings(data);
      if (change.action === "select") {
        setPath(data, EM_PATH.capabilityWebFetchProvider, previous.fetchProvider);
        setPath(data, EM_PATH.capabilityWebProvider, change.provider);
      } else if (change.action === "selectFetch") {
        setPath(data, EM_PATH.capabilityWebFetchProvider, change.provider);
      } else if (change.provider === "tavily") {
        const keys = { ...data.apiKeys as Record<string, string> | undefined, ...apiKeysFromDisk(data) };
        applyApiKeysToDisk(data, { ...keys, TAVILY_API_KEY: change.key.trim() });
        deletePath(data, "apiKeys");
      } else if (change.key.trim()) {
        setPath(data, WEB_ACCESS_KEY_PATHS[change.provider], change.key.trim());
      } else {
        deletePath(data, WEB_ACCESS_KEY_PATHS[change.provider]);
      }
      writeProtectedJson(this.emSettingsPath, data, this.emSettingsOptions());
      const settings = readWebAccessSettings(data);
      const availabilityChanged = previous.provider !== settings.provider || previous.fetchProvider !== settings.fetchProvider
        || Boolean(previous.keys[previous.provider]) !== Boolean(settings.keys[settings.provider])
        || hasWebFetchKey(previous) !== hasWebFetchKey(settings);
      return { settings, availabilityChanged };
    } finally { release(); }
  }

  getVoiceInputKey(): string | undefined {
    const key = getPath(this.readEmSettings(), EM_PATH.capabilityVoiceApiKey);
    return typeof key === "string" && key.trim() ? key.trim() : undefined;
  }

  saveVoiceInputKey(key: string): void {
    // Speech credentials stay out of settings:get and out of the MCP environment pool.
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data = readProtectedJsonOrThrow(this.emSettingsPath, this.emSettingsOptions());
      if (key) setPath(data, EM_PATH.capabilityVoiceApiKey, key);
      else deletePath(data, EM_PATH.capabilityVoiceApiKey);
      writeProtectedJson(this.emSettingsPath, data, this.emSettingsOptions());
    } finally { release(); }
  }

  private readEmSettings(): Record<string, unknown> {
    return readProtectedCached(this.emSettingsPath, this.emSettingsOptions());
  }

  getSettings(): Settings {
    // 磁盘是分组结构：先按 SETTINGS_FIELDS 展平成内存键（含旧扁平结构兜底），再叠加原生配置投影。
    const emData: Record<string, unknown> = { ...flattenEmSettings(this.readEmSettings()), ...nativeViews.get(this.dataDir)?.() };
    return {
      uiLanguage: normalizeUiLanguage(emData.uiLanguage),
      closeToTrayNoticeDismissed: emData.closeToTrayNoticeDismissed === true,
      nativeAi: parseNativeAiSettings(emData.nativeAi),
      nativeConfigMigration: emData.nativeConfigMigration as Settings["nativeConfigMigration"],
      defaultProjectDir: resolveHome((emData.defaultProjectDir as string) || EM_DEFAULTS.defaultProjectDir),
      model: (emData.model as string) || undefined,
      availableModels: (emData.availableModels as string[]) || undefined,
      apiKeys: dropLegacyEncryptedApiKeys(emData.apiKeys as Record<string, string> | undefined),
      manageSkillEnabled: emData.manageSkillEnabled as boolean | undefined,
        memory: parseMemorySettings(emData.memory),
      importExternalSkills: emData.importExternalSkills as boolean | undefined,
      notificationTurnComplete: readNotificationTurnMode(emData.notificationTurnComplete),
      notificationPermission: (emData.notificationPermission as boolean) ?? true,
      notificationQuestion: (emData.notificationQuestion as boolean) ?? true,
      notificationSound: readNotificationSound(emData.notificationSound),
      setupComplete: emData.setupComplete as boolean | undefined,
      lastProjectId: emData.lastProjectId as string | undefined,
      sandboxDisabled: Boolean(emData.sandboxDisabled),
      chatThinkingLevel: (emData.chatThinkingLevel as string) ?? "medium",
      chatPermissionMode: normalizeStoredPermissionMode(emData.chatPermissionMode),
      chatWidth: emData.chatWidth === "wide" ? "wide" : "compact",
      performanceMode: readPerformanceMode(emData.performanceMode),
      chatFontLevel: (emData.chatFontLevel as number) ?? 3,
      // chatFontScale 不兜底:老用户磁盘无此字段时须返回 undefined,
      // 前端 loadFromElectron 才能走 LEGACY_CHAT_FONT_SCALE 旧级别迁移(?? 1 会吞掉迁移)
      chatFontScale: emData.chatFontScale as number | undefined,
      uiFontScale: (emData.uiFontScale as number) ?? 1,
      composerPredictions: emData.composerPredictions === true,
      composerPredictionModel: readPredictionModel(emData.composerPredictionModel),
      labsNewUi: emData.labsNewUi === true,
      labsSeasonalMoments: normalizeSeasonalMoments(emData.labsSeasonalMoments),
      glowColorMode: (emData.glowColorMode as "solid" | "multi") ?? "multi",
      glowColorLight: (emData.glowColorLight as string) || "#16a34a",
      glowColorDark: (emData.glowColorDark as string) || "#4ade80",
      // 光效分组:内置组(代码常量) + 文件自定义组(无则预置 V1「自定义 1」)
      ...(() => {
        const light = mergeGlowGroups(BUILTIN_GLOW_GROUPS.light, emData.glowGroupsLight as GlowColorGroup[], emData.activeGlowGroupLight as string, V1_GLOW_GROUPS.light);
        const dark = mergeGlowGroups(BUILTIN_GLOW_GROUPS.dark, emData.glowGroupsDark as GlowColorGroup[], emData.activeGlowGroupDark as string, V1_GLOW_GROUPS.dark);
        return {
          glowGroupsLight: light.groups,
          glowGroupsDark: dark.groups,
          activeGlowGroupLight: light.activeId,
          activeGlowGroupDark: dark.activeId,
        };
      })(),
      statusTextStyle: (emData.statusTextStyle as "solid" | "shimmer") ?? "shimmer",
      statusColorLight: (emData.statusColorLight as string) || "#16a34a",
      statusColorDark: (emData.statusColorDark as string) || "#4ade80",
      // 状态流光分组:内置组(代码常量) + 文件自定义组
      ...(() => {
        const light = mergeGlowGroups(BUILTIN_STATUS_GROUPS.light, emData.statusTextGroupsLight as GlowColorGroup[], emData.activeStatusGroupLight as string);
        const dark = mergeGlowGroups(BUILTIN_STATUS_GROUPS.dark, emData.statusTextGroupsDark as GlowColorGroup[], emData.activeStatusGroupDark as string);
        return {
          statusTextGroupsLight: light.groups,
          statusTextGroupsDark: dark.groups,
          activeStatusGroupLight: light.activeId,
          activeStatusGroupDark: dark.activeId,
        };
      })(),
      apiProviders: dropLegacyEncryptedProviderKeys(emData.apiProviders as ApiProvidersData | undefined),
      modelParamsMigrated: emData.modelParamsMigrated as boolean | undefined,
      modelIdentityMigrated: emData.modelIdentityMigrated as boolean | undefined,
      mobileAppEnabled: (emData.mobileAppEnabled as boolean) ?? true,
      mobileConnectionGuideDismissed: emData.mobileConnectionGuideDismissed === true,
      mobileAppPort: (emData.mobileAppPort as number) ?? 47_778,
      mobileWebEnabled: (emData.mobileWebEnabled as boolean) ?? false,
      mobileWebPort: (emData.mobileWebPort as number) ?? 47_779,
      wechatEnabled: (emData.wechatEnabled as boolean) ?? false,
      wechatProjectId: (emData.wechatProjectId as string) || undefined,
    };
  }

  getLastProjectId(): string | null {
    return this.getSettings().lastProjectId ?? null;
  }

  /**
   * 记录当前项目，并顺带刷新它在 projects.json 里的 lastOpenedAt（「打开项目」弹窗按此排序）。
   * 合并写在同一个方法里是因为**所有打开项目的入口最终都收敛到这里**：
   * 弹窗选中/切换项目 → 渲染层 settings:set-last-project；新窗口打开 → window:open-project。
   * 单开一条 project:touch IPC 等于让两个入口各写一次同一件事。
   */
  setLastProjectId(projectId: string): void {
    // 先校验两个文件均可读合法，再落第一笔写，避免 projects.json 损坏时 lastProjectId 半写。
    this.getProjects();
    const s = this.getSettings();
    s.lastProjectId = projectId;
    this.writeEmSettings(s);
    this.touchProject(projectId);
  }

  /** 可安全展示给界面的配置损坏状态（不抛错、不含绝对路径或文件内容）。 */
  getConfigProtectionStatus(): Array<{
    target: "projects" | "em-settings"; ok: boolean; kind?: string; code?: string; sha256?: string; hasLastGood: boolean;
  }> {
    return (["projects", "em-settings"] as const).map((target) => {
      const result = target === "projects"
        ? inspectProtectedJson(this.projectsPath, this.projectsOptions())
        : inspectProtectedJson(this.emSettingsPath, this.emSettingsOptions());
      if (result.ok) return { target, ok: true, hasLastGood: result.state === "present" };
      return { target, ok: false, kind: result.error.kind, code: result.error.code, sha256: result.error.detail.sha256, hasLastGood: result.error.detail.hasLastGood === true };
    });
  }

  listConfigRecoveryPoints(target: "projects" | "em-settings") {
    // 不向调用方泄露绝对路径；用 sha256 定位副本。
    const points = target === "projects"
      ? listRecoveryPoints(this.projectsPath, this.projectsOptions())
      : listRecoveryPoints(this.emSettingsPath, this.emSettingsOptions());
    return points.map(({ kind, sha256, size, mtimeMs }) => ({ kind, sha256, size, mtimeMs }));
  }

  /** 显式恢复：持锁执行，失败不改原件；恢复成功后清掉内存缓存以便立刻读到恢复内容。 */
  recoverConfig(target: "projects" | "em-settings", source: RecoverySource): { sha256: string } {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const result = target === "projects"
        ? recoverProtectedJson(this.projectsPath, source, this.projectsOptions())
        : recoverProtectedJson(this.emSettingsPath, source, this.emSettingsOptions());
      fileJsonCache.delete(this.projectsPath);
      fileJsonCache.delete(this.emSettingsPath);
      return result;
    } finally { release(); }
  }

  /** 刷新项目最近打开时间。项目已不在列表中（被删/被过滤）时静默跳过。 */
  private touchProject(id: string): void {
    const projects = this.getProjects();
    const idx = projects.findIndex((p) => p.id === id);
    const current = idx === -1 ? undefined : projects[idx];
    if (!current) return;
    projects[idx] = { ...current, lastOpenedAt: new Date().toISOString() };
    this.saveProjects(projects);
  }

  /**
   * 把 EM 设置写回 `em-settings.json`（分组结构，路径见 em-settings-schema）。
   *
   * 与其它写入点的协作约定：
   * - **保留未识别字段**：`skills.hidden` / `mcp.approved` / `sandbox.extraDomains` 由外部模块直写，
   *   不在本表内，靠这里「先读旧文件」原样带下去，不能被抹掉。
   * - **清掉旧扁平键**：结构迁移把老字段搬到新位置后，这里顺手删除同名旧键——读侧虽有兜底，
   *   但新旧并存会让「哪份才是准的」不可判断。
   * - **空值跳过**：undefined / 空串 / 空数组不写，不把磁盘既有值抹成空。
   *   例外是 `GROUP_ARRAY_KEYS` 那四个分组数组——它们的空数组是「用户删光自定义组」的有效状态，
   *   必须照写，否则旧分组下次启动复活。
   * - **投影字段有前提**：`model` / `availableModels` / `apiProviders` / `chatThinkingLevel` /
   *   `*Migrated` 的真源在 pi 原生文件，但删除必须等原生视图注册或迁移标记落盘——
   *   启动早期 Store 先落一次盘会把迁移正要读的值抹掉（见下方注释）。
   */
  private writeEmSettings(settings: Settings): void {
    const release = lockConfigDirectory(this.dataDir);
    try {
      const data: Record<string, unknown> = readProtectedJsonOrThrow(this.emSettingsPath, this.emSettingsOptions());
      const record = settings as unknown as Record<string, unknown>;
      for (const [field, key] of SETTINGS_FIELDS) {
        const raw = record[key];
        if (GROUP_ARRAY_KEYS.has(key)) {
          // 分组是「内置组 + 自定义组」的合并结果，落盘只保留自定义组（内置组为代码常量，防误改）。
          // 这里**必须连空数组一起写**：过滤后为空正是"用户把自定义组全删了"，跳过写入会让磁盘上
          // 的旧分组在下次启动复活（内置组不落盘，清空不会丢内置组）。
          if (!Array.isArray(raw)) continue;
          setPath(data, field, raw.filter((g) => !(g as { isBuiltin?: boolean } | null)?.isBuiltin));
          continue;
        }
        if (isEmptyValue(raw)) continue;
        setPath(data, field, raw);
      }
      // apiKeys 是一对多形态（结构化位置 + env 池）：值为 undefined 时不动磁盘，避免误清空已配置的 key
      if (settings.apiKeys !== undefined) applyApiKeysToDisk(data, settings.apiKeys);
      // 旧扁平键、旧 apiKeys、已下线字段：一律抹掉，杜绝新旧并存（读侧都有兜底，不会因此读不到值）。
      // 注意**不含** native-config 管的三个键（providerPreferences / legacyProviderIds /
      // nativeConfigVersion）——Store 不读它们，若在这里删掉，启动早期 Store 先写一次就会把
      // 「尚未迁移」的值抹掉。它们由结构迁移负责搬迁。
      // （nativeConfigMigration 在表内：它要经 `getSettings()` 交给界面，且值已先写到新路径，
      //  删掉旧扁平键是安全的。）
      for (const [, key] of SETTINGS_FIELDS) deletePath(data, key);
      for (const key of ["apiKeys", ...OBSOLETE_EM_FIELDS]) deletePath(data, key);
      // 投影字段（model / availableModels / apiProviders / chatThinkingLevel / *Migrated）的真源是
      // pi 原生文件，本就不该落盘——但**只有原生视图已注册（迁移已跑完）时才删**。
      // 否则启动早期 Store 先写一次（窗口先出现，ProjectPage 挂载即写 lastProjectId，而
      // `getNativeConfig` 还在后台做 SDK 冷导入），会把 pi 原生迁移正要读的 apiProviders /
      // chatThinkingLevel 抹掉，用户的供应商、默认模型与思考等级会整体丢失。
      // 判据与改造前一致：原生视图已注册，或迁移标记已落盘（新路径优先，兼容旧扁平键）。
      const nativeMigrated = nativeViews.has(this.dataDir)
        || (getPath(data, EM_PATH.migrationNativeVersion) ?? data.nativeConfigVersion) === 1;
      if (nativeMigrated) for (const key of PROJECTED_FIELDS) deletePath(data, key);
      writeProtectedJson(this.emSettingsPath, data, this.emSettingsOptions());
    } finally { release(); }
  }

  saveSettings(settings: Settings): void {
    this.writeEmSettings(settings);
  }
}
