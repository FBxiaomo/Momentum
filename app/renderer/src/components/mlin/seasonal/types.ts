import type { SeasonalCategory } from "@shared/seasonal-moments";

export type Season = "spring" | "summer" | "autumn" | "winter";

/** 场景主分类（用于预览筛选、设置开关与显示标签） */
export type SceneGroup = "season" | SeasonalCategory;

/** 优先级数值越小越高：重要节日 > 一般节日 > 节气 > 趣味纪念日 > 四季 */
export const SCENE_PRIORITY = {
  majorFestival: 10,
  festival: 20,
  solarTerm: 30,
  funAnniversary: 40,
  season: 50,
} as const;

export type ScenePriority = (typeof SCENE_PRIORITY)[keyof typeof SCENE_PRIORITY];

export type AmbientParticleKind =
  | "none"
  | "snow"
  | "petal"
  | "leaf"
  | "rain"
  | "firefly"
  | "sparkle"
  | "confetti"
  | "osmanthus"
  | "dew"
  | "steam"
  | "heart"
  | "star"
  | "bubble"
  | "ember";

export type GroundTrimKind =
  | "none"
  | "snow-light"
  | "snow-thick"
  | "grass"
  | "petals"
  | "leaves"
  | "reed"
  | "moss"
  | "wheat"
  | "frost"
  | "water"
  | "garland";

/** 原创 SVG 物件 ID（左右两侧各最多一个，保证留白） */
export type ScenePropId =
  | "none"
  // 四季与节气
  | "sprout"
  | "flower-small"
  | "green-leaf"
  | "pinwheel"
  | "maple-leaf"
  | "chestnut"
  | "pine-snow"
  | "snow-pile"
  | "snow-sprout"
  | "puddle"
  | "mushroom"
  | "ladybug"
  | "willow"
  | "qingtuan"
  | "tea-pot-plant"
  | "tea-bud"
  | "green-wheat"
  | "dew-drop"
  | "gold-wheat"
  | "straw-hat"
  | "sun"
  | "sunflower"
  | "watermelon"
  | "mini-fan"
  | "popsicle"
  | "ice-cube"
  | "acorn"
  | "yellow-leaf"
  | "palm-fan"
  | "reed"
  | "osmanthus"
  | "persimmon"
  | "dry-leaf"
  | "scarf"
  | "yarn-ball"
  | "snowman"
  | "snow-pine"
  | "dumpling-bowl"
  | "tangyuan-bowl"
  | "ice-crystal"
  | "hot-drink"
  | "igloo"
  | "kite-tiny"
  | "butterfly"
  // 中国传统节日
  | "year-balloons"
  | "confetti-pop"
  | "laba-porridge"
  | "spoon"
  | "malt-candy"
  | "lantern"
  | "fu-plaque"
  | "reunion-bowl"
  | "firework-mini"
  | "red-envelope"
  | "ingot"
  | "candy-box"
  | "lion-peek"
  | "lantern-duo"
  | "rabbit-lantern"
  | "dragon-horn"
  | "cloud-auspicious"
  | "dragon-peek"
  | "zongzi"
  | "mugwort"
  | "dragon-boat"
  | "magpie"
  | "star-river"
  | "moon"
  | "mooncake"
  | "jade-rabbit"
  | "chrysanthemum"
  | "mini-hill"
  | "dogwood"
  // 国际与公共节日
  | "rose"
  | "envelope"
  | "white-chocolate"
  | "rainbow"
  | "clover"
  | "easter-egg"
  | "chick"
  | "surprise-box"
  | "mustache"
  | "pumpkin"
  | "thanks-card"
  | "jack-o-lantern"
  | "ghost-cute"
  | "stocking"
  | "candy-cane"
  | "xmas-tree"
  | "gift-box"
  | "clock-midnight"
  | "bouquet"
  | "watering-can"
  | "sapling"
  | "smile-face"
  | "water-heart"
  | "mini-earth"
  | "book-bookmark"
  | "hard-hat"
  | "tools-mini"
  | "carnation"
  | "dad-card"
  | "balloons"
  | "blocks-toy"
  | "paper-plane"
  | "seedling-pot"
  | "shell"
  | "crab"
  | "high-five-paws"
  | "chalkboard"
  | "smile-flower"
  | "greeting-envelope"
  // 趣味与纪念日
  | "catnip"
  | "mini-crown"
  | "bone"
  | "mini-cat-visitor"
  | "mini-dog-visitor"
  | "animal-visitor"
  | "pillow"
  | "sleep-bubble"
  | "coffee-cup"
  | "teapot"
  | "chocolate-bar"
  | "mini-pc"
  | "lightbulb"
  | "blocks-house"
  | "cake-candle"
  | "anniversary-card";

export type SceneInteractionKind =
  | "none"
  | "snow-soft"
  | "tree-glow"
  | "firework-once"
  | "petal-flutter"
  | "pinwheel-spin"
  | "leaf-roll"
  | "lantern-sway"
  | "steam-heart"
  | "peek-pop"
  | "ripple"
  | "crab-walk"
  | "plane-glide"
  | "boat-glide"
  | "card-lift"
  | "light-blink"
  | "cursor-blink"
  | "bounce-gentle";

export interface SceneVisualSpec {
  leftProp: ScenePropId;
  rightProp: ScenePropId;
  /** 可选丰富档额外小装饰（仅 rich 档位显示） */
  extraProp?: ScenePropId;
  ground: GroundTrimKind;
  particle: AmbientParticleKind;
  /** 季节色调主题 */
  palette: Season | "festive" | "warm" | "cool" | "night";
  interaction: SceneInteractionKind;
  /** 纪念性场景保持安静低扰动 */
  quiet?: boolean;
  /** 是否有靠近树晃动/亮灯反馈 */
  interactiveTree?: boolean;
}

export interface SceneMeta {
  /** 稳定唯一 ID */
  id: string;
  /** 主分类 */
  group: SceneGroup;
  /** 跨类别复用来源（如清明、冬至同时属于节气与中国传统节日；元旦同时属于传统与国际） */
  altCategories?: readonly SeasonalCategory[];
  /** 适用地区标记（如 "US" / "CA" / "CN" / "GLOBAL"） */
  region: "GLOBAL" | "CN" | "US" | "CA";
  /** 自动选择优先级 */
  priority: ScenePriority;
  /** 是否允许在无外部数据时自动启用（false 表示仅手动预览） */
  autoEnabled: boolean;
  /** 仅手动预览时的原因键（无中文硬编码） */
  manualOnlyReasonKey?: string;
  /** 权威来源/历法口径说明（仅内部审计及测试引用，非用户中文文案） */
  dateSource: string;
  /** 支持年份范围说明 */
  yearCoverage: string;
  /** 推荐用于预览"模拟日期"跳转的示例日期（YYYY-MM-DD） */
  sampleDate: string;
  /** 视觉构图与动效定义 */
  visual: SceneVisualSpec;
}

export interface ResolvedScene {
  scene: SceneMeta;
  /** 命中的原因：固定 / 自动日期 / 默认季节回退 */
  reason: "pinned" | "auto" | "fallback-season";
  /** 当前实际匹配到的日期差（0 表示当天，正数表示距主日天数） */
  distanceDays: number;
  /** 当前用于显示年份数字气球等的本地年份 */
  localYear: number;
  /** 当前用于跨日等逻辑的本地日期 YYYY-MM-DD */
  localDateKey: string;
  /** 春节分日/花灯变体索引（0 表示无特殊变体） */
  variantDay: number;
  /** 当前计算得到的气象季节 */
  season: Season;
  /** 是否为跨年午夜附近窗口 */
  isNewYearTransition: boolean;
  /** 实际生效的来源标签类别（考虑清明/冬至/元旦跨类复用） */
  matchedGroup: SceneGroup;
}
