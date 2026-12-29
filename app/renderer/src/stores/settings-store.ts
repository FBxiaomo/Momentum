import type { PredictionModel, PredictionSettings } from "@shared/composer-prediction";
import { DEFAULT_SEASONAL_MOMENTS, normalizeSeasonalMoments, type SeasonalMomentsSettings } from "@shared/seasonal-moments";
import { buildPerformanceProfileForMode, readPerformanceMode, type PerformanceMode, type PerformanceProfile, type PerformanceTier } from "../../../shared/performance-profile";

export function applyPerformanceTier(tier: PerformanceTier): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.perfTier = tier;
}

export function applyLabsAppearance(enabled: boolean): void {
  if (typeof document === "undefined") return;
  if (enabled) document.documentElement.dataset.labsFluidFrost = "true";
  else delete document.documentElement.dataset.labsFluidFrost;
}

function getInitialPerformanceProfile(): PerformanceProfile {
  const fromPreload = typeof window !== "undefined" ? window.electronAPI?.performanceProfile : undefined;
  if (fromPreload) return fromPreload;
  return buildPerformanceProfileForMode("auto", 8192);
}
import { DEFAULT_NOTIFICATION_SOUND, DEFAULT_NOTIFICATION_TURN_MODE, readNotificationSound, readNotificationTurnMode, type NotificationSound, type NotificationTurnMode } from "@shared/notifications";
import { appMessage } from "../lib/i18n";
import { uiText } from "../lib/i18n";
import type { UiLanguage, UiLanguageState } from "@shared/i18n/locale";
import { applyUiLanguage } from "../lib/i18n";
import { toastError } from "../components/ui/Toast";
import { create } from "zustand";
import { normalizeExtraModels } from "@shared/platform-presets";
import type { ApiProvidersData, ProviderConfig } from "@shared/platform-presets";

/** 多色流光分组:一组命名色彩组合 */
export interface GlowColorGroup {
  id: string;
  name: string;
  colors: string[];
  /** 内置默认组标记(不可删除) */
  isBuiltin?: boolean;
}

/** 内置默认状态流光组 id(亮/暗各一) */
export const BUILTIN_STATUS_GROUP_LIGHT_ID = "status-builtin-light";
export const BUILTIN_STATUS_GROUP_DARK_ID = "status-builtin-dark";

/** 生成分组 id(时间戳,够用且唯一) */
export function newGlowGroupId(): string {
  return `g${Date.now()}`;
}

/** 内置默认状态流光组(代码常量,不落盘) */
export const BUILTIN_STATUS_GROUPS = {
  light: { id: BUILTIN_STATUS_GROUP_LIGHT_ID, name: "默认", colors: ["#7e5bef", "#9b7df4", "#b794f6", "#c084fc", "#df5a74"], isBuiltin: true },
  dark: { id: BUILTIN_STATUS_GROUP_DARK_ID, name: "默认", colors: ["#a78bfa", "#b8a1fc", "#c084fc", "#8b5cf6", "#f472b6"], isBuiltin: true },
} as const satisfies Record<string, GlowColorGroup>;

/** 旧版聊天字号级别(1-6)→ 百分比缩放(相对 14px 基准),仅用于老用户迁移 */
const LEGACY_CHAT_FONT_SCALE: Record<number, number> = {
  1: 0.86, 2: 0.93, 3: 1, 4: 1.07, 5: 1.14, 6: 1.21,
};

/** 应用聊天字号缩放系数到 CSS 变量(消息内容:正文/代码/思考/工具;由滑杆与启动加载共用) */
function applyChatScale(scale: number): void {
  document.documentElement.style.setProperty("--chat-scale", String(scale));
}

/** 应用对话宽度模式到根元素(紧凑=默认缩进/宽松=收窄内边距;由设置页与启动加载共用) */
function applyChatWidth(mode: "compact" | "wide"): void {
  document.documentElement.dataset.chatWidth = mode;
}

/** 应用 UI 字号缩放系数到 CSS 变量(UI 骨架所有文字统一缩放;由滑杆与启动加载共用) */
function applyUiScale(scale: number): void {
  document.documentElement.style.setProperty("--ui-scale", String(scale));
}


/** 自添加模型的显示名映射(键 = 请求标识)——界面一律显示 name,请求标识只用于发请求 */
export function extraModelLabels(cfg?: ProviderConfig | null): Record<string, string> {
  const map: Record<string, string> = {};
  for (const n of normalizeExtraModels(cfg?.extraModels)) map[n.id] = n.name;
  return map;
}

/**
 * 官方目录模型的显示名映射(键 = 请求标识)——官方模型也显示 name,与自添加模型同口径。
 * 目录按供应商拉取(内置供应商才有);自定义供应商返回空表。
 */
export async function officialModelLabels(cfg?: ProviderConfig | null): Promise<Record<string, string>> {
  const presetId = cfg?.presetId;
  if (!presetId || presetId === "custom") return {};
  try {
    const list = await window.electronAPI.agent.getPiModels(presetId);
    const map: Record<string, string> = {};
    for (const m of list ?? []) if (m?.name) map[m.id] = m.name;
    return map;
  } catch {
    return {};
  }
}

interface SettingsState {
  uiLanguage: UiLanguage;
  setUiLanguage: (language: UiLanguage) => Promise<void>;
  syncUiLanguage: (state: UiLanguageState) => Promise<void>;
  composerPredictions: boolean;
  composerPredictionModel: PredictionModel;
  setComposerPredictionModel: (choice: PredictionModel) => Promise<void>;
  syncComposerPredictions: (settings: PredictionSettings) => void;
  setComposerPredictions: (enabled: boolean) => Promise<void>;
  defaultProjectDir: string;
  model: string;
  availableModels: string[];
  /** 模型显示名映射(键 = 请求标识):自添加模型显示声明的名称,官方模型显示官方目录的 name */
  modelLabels: Record<string, string>;
  setupComplete: boolean;
  /** 全局聊天思考等级(新聊天会话初始默认,不控制 agent/task) */
  chatThinkingLevel: string;
  /** 全局默认权限模式(新聊天会话初始默认;输入条可临时切换,切换即更新默认) */
  chatPermissionMode: "readonly" | "standard" | "auto-review" | "full";
  /** Linux 兜底：关闭沙盒运行（系统依赖装不上时的逃生通道，仅 Linux 生效） */
  sandboxDisabled: boolean;
  /** 手机浏览器访问开关（默认关闭，C5）；真值同步见 mobileWeb:get-status */
  mobileWebEnabled: boolean;
  /** 手机浏览器访问端口（默认 47779，C5） */
  mobileWebPort: number;
  /** 聊天字号缩放系数(0.9~1.3,默认 1):控制消息内容(正文/代码/思考/工具折叠)字号 */
  chatFontScale: number;
  /** 对话区宽度模式(默认紧凑):宽松时收窄水平内边距,消息与输入卡片变宽 */
  chatWidth: "compact" | "wide";
  /** 运行期性能模式（auto 自动按物理内存识别 / lite / balanced / full） */
  performanceMode: PerformanceMode;
  /** 当前生效的性能档位配置 */
  performanceProfile: PerformanceProfile;
  /** 界面字号缩放系数(0.9~1.3,默认 1):统一控制 UI 骨架(文件列表/侧边栏/状态栏/设置页/会话列表等)文字 */
  uiFontScale: number;
  /** 实验室「新版页面」控制流光磨砂，关闭时使用正式界面。 */
  labsNewUi: boolean;
  /** 实验室：Mlin 岁时彩蛋 */
  labsSeasonalMoments: SeasonalMomentsSettings;
  /** 轮次完成通知时机 */
  notificationTurnComplete: NotificationTurnMode;
  /** 请求权限确认时提醒 */
  notificationPermission: boolean;
  /** 提问 / 等待用户输入时提醒 */
  notificationQuestion: boolean;
  /** 通知提示音音色 */
  notificationSound: NotificationSound;
  /** Mint 状态文本样式:单色/流光 */
  statusTextStyle: "solid" | "shimmer";
  /** Mint 状态文本单色(亮色模式,与光效色独立) */
  statusColorLight: string;
  /** Mint 状态文本单色(暗色模式) */
  statusColorDark: string;
  /** 状态流光分组(亮色模式;内置「默认」不可删 + 自定义 ≤4) */
  statusTextGroupsLight: GlowColorGroup[];
  /** 状态流光分组(暗色模式) */
  statusTextGroupsDark: GlowColorGroup[];
  /** 当前启用的状态流光分组 id(亮色模式) */
  activeStatusGroupLight: string;
  /** 当前启用的状态流光分组 id(暗色模式) */
  activeStatusGroupDark: string;
  apiProviders: ApiProvidersData | null;
  setDefaultProjectDir: (dir: string) => Promise<void>;
  setModel: (model: string) => void;
  setChatThinkingLevel: (level: string) => void;
  setChatPermissionMode: (mode: "readonly" | "standard" | "auto-review" | "full") => void;
  setSandboxDisabled: (disabled: boolean) => void;
  setChatFontScale: (scale: number) => void;
  setUiFontScale: (scale: number) => void;
  setChatWidth: (mode: "compact" | "wide") => void;
  setPerformanceMode: (mode: PerformanceMode) => void;
  setLabsNewUi: (enabled: boolean) => void;
  setLabsSeasonalMoments: (next: SeasonalMomentsSettings) => Promise<boolean>;
  updateLabsSeasonalMoments: (updater: (current: SeasonalMomentsSettings) => SeasonalMomentsSettings) => Promise<boolean>;
  setNotificationTurnComplete: (v: NotificationTurnMode) => void;
  setNotificationPermission: (v: boolean) => void;
  setNotificationQuestion: (v: boolean) => void;
  setNotificationSound: (v: NotificationSound) => void;
  setStatusTextStyle: (v: "solid" | "shimmer") => void;
  setStatusColorLight: (v: string) => void;
  setStatusColorDark: (v: string) => void;
  setStatusTextGroupsLight: (v: GlowColorGroup[]) => void;
  setStatusTextGroupsDark: (v: GlowColorGroup[]) => void;
  setActiveStatusGroupLight: (v: string) => void;
  setActiveStatusGroupDark: (v: string) => void;
  setApiProviders: (data: ApiProvidersData) => Promise<boolean>;
  activateProvider: (providerId: string) => void;
  loadFromElectron: () => Promise<void>;
}

/** 岁时彩蛋本地写入版本号：防止并发或滞后的 loadFromElectron 旧快照覆盖用户刚做的切换。 */
let seasonalWriteSeq = 0;
let labsWriteSeq = 0;
let predictionWriteSeq = 0;

export const useSettingsStore = create<SettingsState>((set, get) => ({
  uiLanguage: "system",
  syncUiLanguage: async (state) => {
    set({ uiLanguage: state.preference });
    await applyUiLanguage(state);
  },
  setUiLanguage: async (language) => {
    await window.electronAPI.settings.set("uiLanguage", language);
  },
  composerPredictions: false,
  composerPredictionModel: { mode: "session" },
  defaultProjectDir: "~/MomentumProject",
  model: "",
  availableModels: [],
  modelLabels: {},
  apiProviders: null,

  setupComplete: false,
  chatThinkingLevel: "medium",
  chatPermissionMode: "standard",
  sandboxDisabled: false,
  mobileWebEnabled: false,
  mobileWebPort: 47779,
  chatFontScale: 1,
  uiFontScale: 1,
  chatWidth: "compact",
  performanceMode: getInitialPerformanceProfile().mode,
  performanceProfile: getInitialPerformanceProfile(),
  labsNewUi: false,
  labsSeasonalMoments: { ...DEFAULT_SEASONAL_MOMENTS, categories: { ...DEFAULT_SEASONAL_MOMENTS.categories } },
  notificationTurnComplete: DEFAULT_NOTIFICATION_TURN_MODE,
  notificationPermission: true,
  notificationQuestion: true,
  notificationSound: DEFAULT_NOTIFICATION_SOUND,
  statusTextStyle: "shimmer",
  statusColorLight: "#7e5bef",
  statusColorDark: "#4ade80",
  statusTextGroupsLight: [BUILTIN_STATUS_GROUPS.light],
  statusTextGroupsDark: [BUILTIN_STATUS_GROUPS.dark],
  activeStatusGroupLight: BUILTIN_STATUS_GROUP_LIGHT_ID,
  activeStatusGroupDark: BUILTIN_STATUS_GROUP_DARK_ID,

  setModel: (model: string) => {
    set({ model });
    window.electronAPI?.settings?.set?.("model", model).then(() => get().loadFromElectron()).catch((error: Error) => {
      toastError(uiText("ui.settings-store.couldNotSaveDefaultModel", { v0: appMessage(error.message) }));
      void get().loadFromElectron();
    });
  },
  syncComposerPredictions: settings => {
    predictionWriteSeq++;
    set(settings);
  },
  setComposerPredictions: async enabled => {
    const seq = predictionWriteSeq;
    await window.electronAPI.settings.set("composerPredictions", enabled);
    if (seq === predictionWriteSeq) {
      predictionWriteSeq++;
      set({ composerPredictions: enabled });
    }
  },
  setComposerPredictionModel: async choice => {
    const seq = predictionWriteSeq;
    await window.electronAPI.settings.set("composerPredictionModel", choice);
    if (seq === predictionWriteSeq) {
      predictionWriteSeq++;
      set({ composerPredictionModel: choice });
    }
  },
  setDefaultProjectDir: async (dir) => {
    await window.electronAPI?.settings?.set?.("defaultProjectDir", dir);
    set({ defaultProjectDir: dir });
  },
  setChatThinkingLevel: (level: string) => {
    set({ chatThinkingLevel: level });
    window.electronAPI?.settings?.set?.("chatThinkingLevel", level).then(() => get().loadFromElectron()).catch((error: Error) => {
      toastError(uiText("ui.settings-store.couldNotSaveDefaultThinkingLevel", { v0: appMessage(error.message) }));
      void get().loadFromElectron();
    });
  },
  setChatPermissionMode: (mode: "readonly" | "standard" | "auto-review" | "full") => {
    set({ chatPermissionMode: mode });
    window.electronAPI?.settings?.set?.("chatPermissionMode", mode);
  },
  setSandboxDisabled: (disabled: boolean) => {
    set({ sandboxDisabled: disabled });
    window.electronAPI?.settings?.set?.("sandboxDisabled", disabled);
  },
  setChatFontScale: (scale: number) => {
    set({ chatFontScale: scale });
    window.electronAPI?.settings?.set?.("chatFontScale", scale);
    applyChatScale(scale);
  },
  setUiFontScale: (scale: number) => {
    set({ uiFontScale: scale });
    window.electronAPI?.settings?.set?.("uiFontScale", scale);
    applyUiScale(scale);
  },
  setChatWidth: (mode: "compact" | "wide") => {
    set({ chatWidth: mode });
    window.electronAPI?.settings?.set?.("chatWidth", mode);
    applyChatWidth(mode);
  },
  setPerformanceMode: (mode: PerformanceMode) => {
    const safeMode = readPerformanceMode(mode);
    const previous = get().performanceProfile;
    const totalMemMiB = previous.totalMemoryMiB || 8192;
    const profile = buildPerformanceProfileForMode(safeMode, totalMemMiB);
    set({ performanceMode: safeMode, performanceProfile: profile });
    applyPerformanceTier(profile.tier);
    void window.electronAPI?.settings?.set?.("performanceMode", safeMode)?.catch((error: unknown) => {
      // 连续切档时，较早请求的错误不能把较新的选择覆盖掉。
      if (get().performanceProfile !== profile) return;
      set({ performanceMode: previous.mode, performanceProfile: previous });
      applyPerformanceTier(previous.tier);
      toastError(uiText("ui.settings-store.couldNotSavePerformanceMode", { v0: appMessage(error instanceof Error ? error.message : String(error)) }));
    });
  },
  setLabsNewUi: (enabled) => {
    const previous = get().labsNewUi;
    const seq = ++labsWriteSeq;
    set({ labsNewUi: enabled });
    applyLabsAppearance(enabled);

    void window.electronAPI?.settings?.set?.("labsNewUi", enabled)?.catch((error: unknown) => {
      if (labsWriteSeq !== seq) return;
      ++labsWriteSeq;
      set({ labsNewUi: previous });
      applyLabsAppearance(previous);
      toastError(uiText("ui.settings-store.couldNotSaveLabsAppearance", { v0: appMessage(error instanceof Error ? error.message : String(error)) }));
      void get().loadFromElectron();
    });
  },
  setLabsSeasonalMoments: async (next) => {
    const previous = get().labsSeasonalMoments;
    const normalized = normalizeSeasonalMoments(next);
    const seq = ++seasonalWriteSeq;
    set({ labsSeasonalMoments: normalized });
    try {
      await window.electronAPI?.settings?.set?.("labsSeasonalMoments", normalized);
      return true;
    } catch (error) {
      if (seasonalWriteSeq === seq) {
        set({ labsSeasonalMoments: previous });
      }
      toastError(uiText("ui.LabsTab.seasonalSaveFailed", { v0: appMessage(error instanceof Error ? error.message : String(error)) }));
      return false;
    }
  },
  updateLabsSeasonalMoments: async (updater) => {
    const current = get().labsSeasonalMoments;
    return get().setLabsSeasonalMoments(updater(current));
  },
  setNotificationTurnComplete: (v) => { set({ notificationTurnComplete: v }); window.electronAPI?.settings?.set?.("notificationTurnComplete", v); },
  setNotificationPermission: (v) => { set({ notificationPermission: v }); window.electronAPI?.settings?.set?.("notificationPermission", v); },
  setNotificationQuestion: (v) => { set({ notificationQuestion: v }); window.electronAPI?.settings?.set?.("notificationQuestion", v); },
  setNotificationSound: (v) => { set({ notificationSound: v }); window.electronAPI?.settings?.set?.("notificationSound", v); },
  setStatusTextStyle: (v) => { set({ statusTextStyle: v }); window.electronAPI?.settings?.set?.("statusTextStyle", v); },
  setStatusColorLight: (v) => { set({ statusColorLight: v }); window.electronAPI?.settings?.set?.("statusColorLight", v); },
  setStatusColorDark: (v) => { set({ statusColorDark: v }); window.electronAPI?.settings?.set?.("statusColorDark", v); },
  setStatusTextGroupsLight: (v) => { set({ statusTextGroupsLight: v }); window.electronAPI?.settings?.set?.("statusTextGroupsLight", v); },
  setStatusTextGroupsDark: (v) => { set({ statusTextGroupsDark: v }); window.electronAPI?.settings?.set?.("statusTextGroupsDark", v); },
  setActiveStatusGroupLight: (v) => { set({ activeStatusGroupLight: v }); window.electronAPI?.settings?.set?.("activeStatusGroupLight", v); },
  setActiveStatusGroupDark: (v) => { set({ activeStatusGroupDark: v }); window.electronAPI?.settings?.set?.("activeStatusGroupDark", v); },

  setApiProviders: async (data: ApiProvidersData) => {
    try {
      await window.electronAPI.settings.set("apiProviders", data);
      await get().loadFromElectron();
      return true;
    } catch (error) {
      toastError(uiText("ui.settings-store.couldNotSaveProvider", { v0: appMessage((error as Error).message) }));
      await get().loadFromElectron();
      return false;
    }
  },

  activateProvider: (providerId: string) => {
    const current = get().apiProviders;
    if (current) void get().setApiProviders({ ...current, current: providerId });
  },

  loadFromElectron: async () => {
    try {
      if (window.electronAPI?.settings?.get) {
        const writeSeqBeforeLoad = seasonalWriteSeq;
        const labsSeqBeforeLoad = labsWriteSeq;
        const predictionSeqBeforeLoad = predictionWriteSeq;
        const settings = await window.electronAPI.settings.get();
        const nextLabsAppearance = labsSeqBeforeLoad === labsWriteSeq
          ? settings.labsNewUi === true : get().labsNewUi;
        const providers = (settings.apiProviders as ApiProvidersData | undefined) ?? null;
        const nextSeasonal =
          seasonalWriteSeq === writeSeqBeforeLoad
            ? normalizeSeasonalMoments(settings.labsSeasonalMoments)
            : get().labsSeasonalMoments;
        set({
          ...(predictionSeqBeforeLoad === predictionWriteSeq ? {
            composerPredictions: settings.composerPredictions === true,
            composerPredictionModel: settings.composerPredictionModel ?? { mode: "session" },
          } : {}),
          defaultProjectDir: settings.defaultProjectDir || "~/MomentumProject",
          model: settings.model ?? "",
          availableModels: settings.availableModels ?? [],
          chatThinkingLevel: settings.chatThinkingLevel ?? "medium",
          chatPermissionMode: (settings.chatPermissionMode as "readonly" | "standard" | "auto-review" | "full") ?? "standard",
          sandboxDisabled: Boolean(settings.sandboxDisabled),
          mobileWebEnabled: Boolean(settings.mobileWebEnabled),
          mobileWebPort: settings.mobileWebPort ?? 47779,
          chatFontScale: settings.chatFontScale ?? LEGACY_CHAT_FONT_SCALE[settings.chatFontLevel ?? 3] ?? 1,
          uiFontScale: settings.uiFontScale ?? 1,
          chatWidth: settings.chatWidth === "wide" ? "wide" : "compact",
          ...(() => {
            const perfMode = readPerformanceMode(settings.performanceMode);
            const totalMemMiB = get().performanceProfile.totalMemoryMiB || 8192;
            const profile = buildPerformanceProfileForMode(perfMode, totalMemMiB);
            applyPerformanceTier(profile.tier);
            return { performanceMode: perfMode, performanceProfile: profile };
          })(),
          labsNewUi: nextLabsAppearance,
          labsSeasonalMoments: nextSeasonal,
          notificationTurnComplete: readNotificationTurnMode(settings.notificationTurnComplete),
          notificationPermission: settings.notificationPermission ?? true,
          notificationQuestion: settings.notificationQuestion ?? true,
          notificationSound: readNotificationSound(settings.notificationSound),
          statusTextStyle: (settings.statusTextStyle as "solid" | "shimmer") ?? "shimmer",
          statusColorLight: settings.statusColorLight ?? "#7e5bef",
          statusColorDark: settings.statusColorDark ?? "#4ade80",
          // 分组由主进程合并(内置常量 + 文件自定义组),空则用内置兜底
          statusTextGroupsLight: settings.statusTextGroupsLight?.length ? settings.statusTextGroupsLight : [BUILTIN_STATUS_GROUPS.light],
          statusTextGroupsDark: settings.statusTextGroupsDark?.length ? settings.statusTextGroupsDark : [BUILTIN_STATUS_GROUPS.dark],
          activeStatusGroupLight: settings.activeStatusGroupLight ?? BUILTIN_STATUS_GROUP_LIGHT_ID,
          activeStatusGroupDark: settings.activeStatusGroupDark ?? BUILTIN_STATUS_GROUP_DARK_ID,
          setupComplete: settings.setupComplete ?? false,
          apiProviders: providers,
          modelLabels: extraModelLabels(providers?.current ? providers.configs?.[providers.current] : undefined),
        });
        // 官方目录的展示名异步补进映射(聊天输入条等消费 modelLabels)
        const activeCfg = providers?.current ? providers.configs?.[providers.current] : undefined;
        if (activeCfg) {
          void officialModelLabels(activeCfg).then((official) => {
            if (get().apiProviders !== providers || Object.keys(official).length === 0) return;
            set({ modelLabels: { ...official, ...get().modelLabels } });
          });
        }
        // 启动时应用字号 CSS 变量——否则设置只在拖动滑杆时生效,重启后回落默认值
        const chatScale = settings.chatFontScale ?? LEGACY_CHAT_FONT_SCALE[settings.chatFontLevel ?? 3] ?? 1;
        applyLabsAppearance(nextLabsAppearance);
        applyChatScale(chatScale);
        applyUiScale(settings.uiFontScale ?? 1);
        // 启动时应用宽度模式——否则设置只在切换时生效,重启后回落紧凑
        applyChatWidth(settings.chatWidth === "wide" ? "wide" : "compact");

        // 老版本只有 chatFontLevel(1-6 级):迁移为百分比并落盘新字段
        if (settings.chatFontScale === undefined && settings.chatFontLevel !== undefined) {
          window.electronAPI?.settings?.set?.("chatFontScale", chatScale);
        }
      }
    } catch { /* electronAPI unavailable */ }
  },
}));
