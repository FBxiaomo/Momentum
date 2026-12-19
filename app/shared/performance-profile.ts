/**
 * 运行期性能档位配置（全仓单一真相源）。
 *
 * 按机器总物理内存自动识别默认档位，并允许用户在设置中手动覆盖。
 * 核显共享显存会使 Windows/Linux 上报的 os.totalmem() 略低于标称值（如 2GB 实测约 1.85GB），
 * 因此阈值预留容差：<= 3 GiB 为 lite，<= 6 GiB 为 balanced，其余为 full。
 */

export type PerformanceMode = "auto" | "lite" | "balanced" | "full";
export type PerformanceTier = "lite" | "balanced" | "full";

export interface PerformanceProfile {
  mode: PerformanceMode;
  tier: PerformanceTier;
  totalMemoryMiB: number;
  /** 是否在首屏后投机预热 Pi SDK 与模型运行时 */
  prewarmSdk: boolean;
  /** 是否在编辑草稿时提前预热 Windows 沙盒 worker */
  prewarmWindowsDraft: boolean;
  /** 同时保持挂载的编辑器实例上限（非脏且非激活的超出部分按 LRU 卸载） */
  maxMountedEditors: number;
  /** 非活跃、非运行中聊天标签页的消息缓存自动驱逐时长（ms），null 表示不自动驱逐 */
  chatIdleEvictMs: number | null;
  /** 关闭标签页后主进程延迟回收会话的时长（ms） */
  sessionReclaimDelayMs: number;
  /** 主进程空闲会话自动休眠时长（ms），null 表示仅在内存紧张或关标签后回收 */
  sessionIdleSleepMs: number | null;
  /** Windows 沙盒 worker 在无租约空闲后自动退出的时长（ms），null 表示常驻 */
  sandboxWorkerIdleMs: number | null;
  /** 是否关闭 Monaco 的 TS/JS 语义诊断校验 */
  disableMonacoSemanticValidation: boolean;
  /** 是否关闭 Monaco 的 TS/JS 语法诊断校验 */
  disableMonacoSyntaxValidation: boolean;
  /** 是否启用轻量视觉降级（关闭毛玻璃、无限装饰动画与常驻 will-change） */
  reducedVisualEffects: boolean;
  /** 是否关闭大半径环境光晕模糊动画 */
  disableHeavyAmbientBlur: boolean;
  /** 是否优先使用系统原生字体栈（避免加载 MiSans VF 分片） */
  preferSystemFont: boolean;
  /** Chromium 渲染进程 V8 老生代堆上限（MiB），null 表示保持默认 */
  v8MaxOldSpaceMiB: number | null;
  /** Chromium 渲染进程数量上限，null 表示保持默认 */
  rendererProcessLimit: number | null;
  /** Chromium 光栅化线程数上限，null 表示保持默认 */
  rasterThreads: number | null;
}

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

const TIER_PRESETS: Record<PerformanceTier, Omit<PerformanceProfile, "mode" | "tier" | "totalMemoryMiB">> = {
  lite: {
    prewarmSdk: false,
    prewarmWindowsDraft: false,
    maxMountedEditors: 1,
    chatIdleEvictMs: 30_000,
    sessionReclaimDelayMs: 15_000,
    sessionIdleSleepMs: 60_000,
    sandboxWorkerIdleMs: 45_000,
    disableMonacoSemanticValidation: true,
    disableMonacoSyntaxValidation: true,
    reducedVisualEffects: true,
    disableHeavyAmbientBlur: true,
    preferSystemFont: true,
    v8MaxOldSpaceMiB: 256,
    rendererProcessLimit: 2,
    rasterThreads: 1,
  },
  balanced: {
    prewarmSdk: true,
    prewarmWindowsDraft: false,
    maxMountedEditors: 3,
    chatIdleEvictMs: 120_000,
    sessionReclaimDelayMs: 60_000,
    sessionIdleSleepMs: 180_000,
    sandboxWorkerIdleMs: 120_000,
    disableMonacoSemanticValidation: true,
    disableMonacoSyntaxValidation: false,
    reducedVisualEffects: false,
    disableHeavyAmbientBlur: true,
    preferSystemFont: false,
    v8MaxOldSpaceMiB: 512,
    rendererProcessLimit: 4,
    rasterThreads: null,
  },
  full: {
    prewarmSdk: true,
    prewarmWindowsDraft: true,
    maxMountedEditors: Number.POSITIVE_INFINITY,
    chatIdleEvictMs: null,
    sessionReclaimDelayMs: 120_000,
    sessionIdleSleepMs: null,
    sandboxWorkerIdleMs: null,
    disableMonacoSemanticValidation: false,
    disableMonacoSyntaxValidation: false,
    reducedVisualEffects: false,
    disableHeavyAmbientBlur: false,
    preferSystemFont: false,
    v8MaxOldSpaceMiB: null,
    rendererProcessLimit: null,
    rasterThreads: null,
  },
};

export function readPerformanceMode(raw: unknown): PerformanceMode {
  return raw === "lite" || raw === "balanced" || raw === "full" || raw === "auto" ? raw : "auto";
}

export function detectPerformanceTier(totalMemoryBytes: number): PerformanceTier {
  if (!Number.isFinite(totalMemoryBytes) || totalMemoryBytes <= 0) return "balanced";
  if (totalMemoryBytes <= 3 * GiB) return "lite";
  if (totalMemoryBytes <= 6 * GiB) return "balanced";
  return "full";
}

export function resolvePerformanceProfile(mode: PerformanceMode, totalMemoryBytes: number): PerformanceProfile {
  const safeBytes = Number.isFinite(totalMemoryBytes) && totalMemoryBytes > 0 ? totalMemoryBytes : 0;
  const tier: PerformanceTier = mode === "auto" ? detectPerformanceTier(safeBytes) : mode;
  return {
    mode,
    tier,
    totalMemoryMiB: Math.round(safeBytes / MiB),
    ...TIER_PRESETS[tier],
  };
}

/** 仅根据已解析的 tier 与总内存构造预设，供 preload 与前端即时切换复用 */
export function buildPerformanceProfileForMode(mode: PerformanceMode, totalMemoryMiB: number): PerformanceProfile {
  const bytes = Number.isFinite(totalMemoryMiB) && totalMemoryMiB > 0 ? totalMemoryMiB * MiB : 0;
  return resolvePerformanceProfile(mode, bytes);
}
