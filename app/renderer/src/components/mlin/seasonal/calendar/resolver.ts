import type { SeasonalCategory, SeasonalMomentsSettings } from "@shared/seasonal-moments";
import { formatLocalDateKey } from "@shared/seasonal-moments";
import { SEASONAL_BY_ID, SEASONAL_CATALOG } from "../catalog";
import { LUNAR_YEAR_TABLE } from "./lunar-table";
import {
  caThanksgiving,
  dayOfYearDate,
  diffDaysYmd,
  easterSunday,
  fathersDay,
  formatYmd,
  mothersDay,
  nthWeekdayOfMonth,
  usThanksgiving,
  worldSmileDay,
} from "./holidays";
import { getSolarTermsForYear } from "./solar-terms";
import type { ResolvedScene, SceneGroup, SceneMeta, Season } from "../types";

/** 常见南半球地区码（用于气象四季对调；节气仍按中国历书） */
const SOUTHERN_HEMISPHERE_REGIONS = new Set([
  "AU", "NZ", "AR", "CL", "BR", "ZA", "UY", "PY", "BO", "PE", "ID", "MG", "ZW", "NA", "BW",
]);

export interface ResolveInput {
  now: Date;
  settings: SeasonalMomentsSettings;
  /** BCP 47 地区或语言（如 zh-CN / en-US / en-CA / en-AU），不请求定位 */
  locale?: string;
  /** 可选覆盖地区码（主要用于测试） */
  region?: string;
  /** 可选覆盖 Momentum 项目周年日 YYYY-MM-DD（仅当外部核实后注入） */
  momentumAnniversary?: string | null;
}

interface CandidateMatch {
  scene: SceneMeta;
  distanceDays: number;
  variantDay: number;
  matchedGroup: SceneGroup;
  order: number;
}

/** 从 BCP 47 locale 解析大写地区码 */
export function extractRegionFromLocale(locale?: string): string {
  if (!locale) return "";
  const parts = locale.replace(/_/g, "-").split("-");
  const regionPart = parts.slice(1).find((p) => /^[a-zA-Z]{2}$/.test(p));
  return regionPart ? regionPart.toUpperCase() : "";
}

/** 气象四季计算（北半球 3-5 春 / 6-8 夏 / 9-11 秋 / 12-2 冬，南半球对调） */
export function computeSeason(month: number, region?: string): Season {
  const base: Season =
    month >= 3 && month <= 5 ? "spring"
    : month >= 6 && month <= 8 ? "summer"
    : month >= 9 && month <= 11 ? "autumn"
    : "winter";
  if (!region || !SOUTHERN_HEMISPHERE_REGIONS.has(region.toUpperCase())) return base;
  return base === "spring" ? "autumn"
    : base === "summer" ? "winter"
    : base === "autumn" ? "spring"
    : "summer";
}

function isSceneAllowedByCategories(
  scene: SceneMeta,
  categories: SeasonalMomentsSettings["categories"],
): { allowed: boolean; matchedGroup: SceneGroup } {
  if (scene.group === "season") return { allowed: true, matchedGroup: "season" };
  if (categories[scene.group]) return { allowed: true, matchedGroup: scene.group };
  const alt = scene.altCategories?.find((cat: SeasonalCategory) => categories[cat]);
  if (alt) return { allowed: true, matchedGroup: alt };
  return { allowed: false, matchedGroup: scene.group };
}

/** 距当地下一午夜的毫秒数（至少 1000ms，防零间隔抖动） */
export function msUntilNextLocalMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 50);
  return Math.max(1000, next.getTime() - now.getTime());
}

/** 收集某一公历日期附近的有效候选场景 */
function collectCandidates(
  localDateKey: string,
  year: number,
  region: string,
  settings: SeasonalMomentsSettings,
  momentumAnniversary?: string | null,
): CandidateMatch[] {
  const orderOf = new Map<string, number>();
  SEASONAL_CATALOG.forEach((s, idx) => orderOf.set(s.id, idx));

  const matches: CandidateMatch[] = [];
  const push = (id: string, distanceDays: number, variantDay = 0) => {
    const scene = SEASONAL_BY_ID.get(id);
    if (!scene) return;
    if (id === "fun-momentum-anniversary" && !momentumAnniversary) return;
    if (!scene.autoEnabled && id !== "fun-momentum-anniversary") return;
    const { allowed, matchedGroup } = isSceneAllowedByCategories(scene, settings.categories);
    if (!allowed) return;
    matches.push({
      scene,
      distanceDays,
      variantDay,
      matchedGroup,
      order: orderOf.get(id) ?? 999,
    });
  };

  // ── 1. 固定公历与窗口 ──
  const md = localDateKey.slice(5);
  const checkExact = (id: string, target: string, windowBefore = 0, windowAfter = 0) => {
    const diff = diffDaysYmd(localDateKey, target);
    if (diff >= -windowBefore && diff <= windowAfter) {
      push(id, Math.abs(diff));
    }
  };

  // 跨年与元旦窗口（12/31 跨年夜，1/1-1/2 元旦）
  if (md === "12-31") push("intl-new-years-eve", 0);
  if (md === "01-01") push("new-years-day", 0);
  if (md === "01-02") push("new-years-day", 1);

  // 圣诞窗口（12/23–12/26，24 日优先平安夜）
  if (md === "12-24") {
    push("intl-christmas-eve", 0);
  } else {
    checkExact("intl-christmas", formatYmd(year, 12, 25), 2, 1);
  }

  // 其他公历节日
  checkExact("intl-valentines", formatYmd(year, 2, 14));
  checkExact("intl-white-day", formatYmd(year, 3, 14));
  checkExact("intl-st-patricks", formatYmd(year, 3, 17));
  checkExact("intl-april-fools", formatYmd(year, 4, 1));
  checkExact("intl-halloween", formatYmd(year, 10, 31));
  checkExact("intl-womens-day", formatYmd(year, 3, 8));
  checkExact("intl-arbor-day", formatYmd(year, 3, 12));
  checkExact("intl-happiness-day", formatYmd(year, 3, 20));
  checkExact("intl-water-day", formatYmd(year, 3, 22));
  checkExact("intl-earth-day", formatYmd(year, 4, 22));
  checkExact("intl-book-day", formatYmd(year, 4, 23));
  checkExact("intl-labor-day", formatYmd(year, 5, 1));
  checkExact("intl-childrens-day", formatYmd(year, 6, 1));
  checkExact("intl-environment-day", formatYmd(year, 6, 5));
  checkExact("intl-oceans-day", formatYmd(year, 6, 8));
  checkExact("intl-friendship-day", formatYmd(year, 7, 30));
  checkExact("intl-teachers-day", formatYmd(year, 9, 10));
  checkExact("intl-greeting-day", formatYmd(year, 11, 21));

  // 趣味公历节日
  checkExact("fun-blocks-day", formatYmd(year, 1, 28));
  checkExact("fun-creativity-day", formatYmd(year, 4, 21));
  checkExact("fun-tea-day", formatYmd(year, 5, 21));
  checkExact("fun-chocolate-day", formatYmd(year, 7, 7));
  checkExact("fun-cat-day", formatYmd(year, 8, 8));
  checkExact("fun-dog-day", formatYmd(year, 8, 26));
  checkExact("fun-coffee-day", formatYmd(year, 10, 1));
  checkExact("fun-animal-day", formatYmd(year, 10, 4));
  checkExact("fun-programmer-day", dayOfYearDate(year, 256));

  // ── 2. 浮动公历节日 ──
  checkExact("intl-easter", easterSunday(year));
  checkExact("intl-mothers-day", mothersDay(year));
  checkExact("intl-fathers-day", fathersDay(year));
  checkExact("intl-smile-day", worldSmileDay(year));
  // 世界睡眠日：3 月第 3 个星期五
  checkExact("fun-sleep-day", nthWeekdayOfMonth(year, 3, 5, 3));

  // 感恩节按地区区分（CA 为加拿大 10 月第 2 个周一，其他/未知默认美国 11 月第 4 个周四）
  if (region === "CA") {
    checkExact("intl-thanksgiving-ca", caThanksgiving(year));
  } else {
    checkExact("intl-thanksgiving-us", usThanksgiving(year));
  }

  // ── 3. 纪念日（必须具备可靠记录，不追溯编造） ──
  if (momentumAnniversary && /^\d{4}-\d{2}-\d{2}$/.test(momentumAnniversary)) {
    const startYear = Number(momentumAnniversary.slice(0, 4));
    if (year > startYear && md === momentumAnniversary.slice(5)) {
      push("fun-momentum-anniversary", 0, year - startYear);
    }
  }
  if (settings.firstEnabledDate && /^\d{4}-\d{2}-\d{2}$/.test(settings.firstEnabledDate)) {
    const startYear = Number(settings.firstEnabledDate.slice(0, 4));
    if (year > startYear && md === settings.firstEnabledDate.slice(5)) {
      push("fun-companion-anniversary", 0, year - startYear);
    }
  }

  // ── 4. 二十四节气（当天及随后 2 天） ──
  const terms = getSolarTermsForYear(year);
  if (terms) {
    for (const term of terms) {
      const diff = diffDaysYmd(localDateKey, term.dateKey);
      if (diff >= 0 && diff <= 2) {
        push(term.id, diff);
      }
    }
  }

  // ── 5. 中国传统农历节日（支持 2020–2035，跨年检查邻年） ──
  const lunarEntry = LUNAR_YEAR_TABLE[year];
  if (lunarEntry) {
    for (const d of lunarEntry.laba) checkExact("cn-laba", d);
    for (const d of lunarEntry.little23) checkExact("cn-little-new-year", d);
    for (const d of lunarEntry.little24) checkExact("cn-little-new-year", d);
    checkExact("cn-new-years-eve", lunarEntry.eve);
    checkExact("cn-lantern", lunarEntry.lantern);
    checkExact("cn-longtaitou", lunarEntry.longtaitou);
    checkExact("cn-dragon-boat", lunarEntry.dragonBoat);
    checkExact("cn-qixi", lunarEntry.qixi);
    checkExact("cn-mid-autumn", lunarEntry.midAutumn, 1, 1);
    checkExact("cn-double-ninth", lunarEntry.doubleNinth);

    const springDiff = diffDaysYmd(localDateKey, lunarEntry.spring);
    if (springDiff === 0) push("cn-spring-day1", 0, 1);
    else if (springDiff >= 1 && springDiff <= 4) push("cn-spring-day2-5", springDiff, springDiff + 1);
    else if (springDiff >= 5 && springDiff <= 13) push("cn-spring-day6-14", springDiff, springDiff + 1);
  }

  return matches;
}

/**
 * 解析当前时刻应展示的岁时场景（纯函数，无副作用）。
 * 排序：优先级（重要节日 > 一般节日 > 节气 > 趣味纪念日 > 四季） -> 距主日最近 -> 目录稳定顺序。
 */
export function resolveActiveScene(input: ResolveInput): ResolvedScene {
  const { now, settings, momentumAnniversary } = input;
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const localDateKey = formatLocalDateKey(now);
  const region = (input.region ?? extractRegionFromLocale(input.locale)).toUpperCase();
  const season = computeSeason(month, region);
  const isNewYearTransition =
    (month === 12 && now.getDate() === 31 && now.getHours() === 23 && now.getMinutes() >= 58) ||
    (month === 1 && now.getDate() === 1 && now.getHours() === 0 && now.getMinutes() < 2);

  // 固定场景优先
  if (settings.mode === "pinned" && settings.pinnedSceneId) {
    const pinned = SEASONAL_BY_ID.get(settings.pinnedSceneId);
    if (pinned) {
      return {
        scene: pinned,
        reason: "pinned",
        distanceDays: 0,
        localYear: year,
        localDateKey,
        variantDay: pinned.id === "cn-spring-day2-5" ? 2 : pinned.id === "cn-spring-day6-14" ? 6 : 0,
        season,
        isNewYearTransition,
        matchedGroup: pinned.group,
      };
    }
  }

  const candidates = collectCandidates(localDateKey, year, region, settings, momentumAnniversary);
  if (candidates.length > 0) {
    candidates.sort((a, b) => {
      if (a.scene.priority !== b.scene.priority) return a.scene.priority - b.scene.priority;
      if (a.distanceDays !== b.distanceDays) return a.distanceDays - b.distanceDays;
      return a.order - b.order;
    });
    const winner = candidates[0]!;
    return {
      scene: winner.scene,
      reason: "auto",
      distanceDays: winner.distanceDays,
      localYear: year,
      localDateKey,
      variantDay: winner.variantDay,
      season,
      isNewYearTransition,
      matchedGroup: winner.matchedGroup,
    };
  }

  // 无节日或年份超出历表范围时回退四季底景
  const seasonScene = SEASONAL_BY_ID.get(`season-${season}`) ?? SEASONAL_CATALOG[0]!;
  return {
    scene: seasonScene,
    reason: "fallback-season",
    distanceDays: 0,
    localYear: year,
    localDateKey,
    variantDay: 0,
    season,
    isNewYearTransition,
    matchedGroup: "season",
  };
}
