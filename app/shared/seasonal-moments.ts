/**
 * Mlin 岁时彩蛋（Seasonal Moments）共享设置模型与校验函数。
 * 供主进程 Store / IPC 与渲染层共用，不含本地化显示文案。
 */

export const SEASONAL_CATEGORIES = [
  "solar-term",
  "cn-festival",
  "intl-festival",
  "fun-anniversary",
] as const;

export type SeasonalCategory = (typeof SEASONAL_CATEGORIES)[number];

export type SeasonalMode = "auto" | "pinned";
export type SeasonalRichness = "minimal" | "standard" | "rich";
export type SeasonalReducedMotion = "system" | "reduce";

export interface SeasonalCategoryToggles {
  "solar-term": boolean;
  "cn-festival": boolean;
  "intl-festival": boolean;
  "fun-anniversary": boolean;
}

export interface SeasonalMomentsSettings {
  /** 总开关，新旧用户均默认关闭 */
  enabled: boolean;
  /** 自动跟随日期或固定场景 */
  mode: SeasonalMode;
  /** 固定模式下的场景 ID */
  pinnedSceneId: string | null;
  /** 视觉丰富度 */
  richness: SeasonalRichness;
  /** 自动模式下参与选择的主题类别（四季始终作为底景启用） */
  categories: SeasonalCategoryToggles;
  /** 动态效果偏好：跟随系统或主动减少 */
  reducedMotion: SeasonalReducedMotion;
  /** 首次实际启用岁时彩蛋的本地日期（YYYY-MM-DD），仅在真实启用时写入，不追溯编造 */
  firstEnabledDate: string | null;
}

export const DEFAULT_SEASONAL_CATEGORIES: SeasonalCategoryToggles = {
  "solar-term": true,
  "cn-festival": true,
  "intl-festival": true,
  "fun-anniversary": true,
};

export const DEFAULT_SEASONAL_MOMENTS: SeasonalMomentsSettings = {
  enabled: false,
  mode: "auto",
  pinnedSceneId: null,
  richness: "standard",
  categories: { ...DEFAULT_SEASONAL_CATEGORIES },
  reducedMotion: "system",
  firstEnabledDate: null,
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SCENE_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** 格式化本地日期为 YYYY-MM-DD */
export function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function isValidLocalDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(y, m - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
}

/** 校验并归一化岁时彩蛋设置，对损坏、缺失或未知字段安全回退默认值。 */
export function normalizeSeasonalMoments(
  raw: unknown,
  knownSceneIds?: ReadonlySet<string>,
): SeasonalMomentsSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ...DEFAULT_SEASONAL_MOMENTS,
      categories: { ...DEFAULT_SEASONAL_CATEGORIES },
    };
  }
  const src = raw as Record<string, unknown>;
  const enabled = src.enabled === true;
  const rawMode = src.mode;
  const rawPinned = typeof src.pinnedSceneId === "string" ? src.pinnedSceneId.trim() : "";
  const validFormat = SCENE_ID_RE.test(rawPinned);
  const known = !knownSceneIds || knownSceneIds.has(rawPinned);
  const pinnedSceneId = rawPinned && validFormat && known ? rawPinned : null;
  // 若模式为 pinned 但场景 ID 缺失/未知，安全退回 auto
  const mode: SeasonalMode = rawMode === "pinned" && pinnedSceneId ? "pinned" : "auto";

  const richness: SeasonalRichness =
    src.richness === "minimal" || src.richness === "rich" || src.richness === "standard"
      ? src.richness
      : "standard";

  const rawCats =
    src.categories && typeof src.categories === "object" && !Array.isArray(src.categories)
      ? (src.categories as Record<string, unknown>)
      : {};
  const categories: SeasonalCategoryToggles = {
    "solar-term": rawCats["solar-term"] !== false,
    "cn-festival": rawCats["cn-festival"] !== false,
    "intl-festival": rawCats["intl-festival"] !== false,
    "fun-anniversary": rawCats["fun-anniversary"] !== false,
  };

  const reducedMotion: SeasonalReducedMotion =
    src.reducedMotion === "reduce" ? "reduce" : "system";

  const firstEnabledDate = isValidLocalDateKey(src.firstEnabledDate) ? src.firstEnabledDate : null;

  return {
    enabled,
    mode,
    pinnedSceneId,
    richness,
    categories,
    reducedMotion,
    firstEnabledDate,
  };
}

/** 深比较两份归一化设置是否一致，用于避免无效写入。 */
export function sameSeasonalMoments(a: SeasonalMomentsSettings, b: SeasonalMomentsSettings): boolean {
  return (
    a.enabled === b.enabled &&
    a.mode === b.mode &&
    a.pinnedSceneId === b.pinnedSceneId &&
    a.richness === b.richness &&
    a.reducedMotion === b.reducedMotion &&
    a.firstEnabledDate === b.firstEnabledDate &&
    a.categories["solar-term"] === b.categories["solar-term"] &&
    a.categories["cn-festival"] === b.categories["cn-festival"] &&
    a.categories["intl-festival"] === b.categories["intl-festival"] &&
    a.categories["fun-anniversary"] === b.categories["fun-anniversary"]
  );
}
