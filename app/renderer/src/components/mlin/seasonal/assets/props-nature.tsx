import type { ScenePropId } from "../types";

export interface PropRenderOptions {
  /** 动态年份数字（元旦气球等） */
  year?: number;
  /** 春节分日/花灯变体索引 */
  variantDay?: number;
  /** 树灯靠近点亮状态 */
  lit?: boolean;
  /** 稀有事件触发（如礼物盒打开） */
  opened?: boolean;
  /** SVG 唯一 ID 前缀 */
  uid?: string;
}

const INK = "#3c3b36";
const PINE = "#4d7c60";
const PINE_DARK = "#365c45";
const LEAF = "#6fa36a";
const LEAF_LIGHT = "#a2cf87";
const CREAM = "#f7f3ea";
const SNOW = "#faf8f2";
const BERRY = "#c85a53";
const WARM = "#f0c46c";
const ORANGE = "#e39155";
const WOOD = "#9c7051";
const SKY = "#9cc5dc";
const PINK = "#e8a5ad";

/** 四季与二十四节气原创手绘 SVG 物件（viewBox="0 0 36 36"） */
export function renderNatureProp(id: ScenePropId, opts: PropRenderOptions = {}): JSX.Element | null {
  switch (id) {
    case "sprout":
      return (
        <g stroke={INK} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 31V18" fill="none" stroke={PINE} strokeWidth="2.2" />
          <path d="M18 22C12 22 9 17 10 13C15 13 18 17 18 22Z" fill={LEAF_LIGHT} />
          <path d="M18 19C24 19 27 14 26 10C21 10 18 14 18 19Z" fill={LEAF} />
          <ellipse cx="18" cy="31" rx="8" ry="2.2" fill={WOOD} stroke="none" opacity="0.45" />
        </g>
      );
    case "snow-sprout":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 31C8 24 14 22 18 23C23 22 28 24 30 31Z" fill={SNOW} />
          <path d="M18 26V17" fill="none" stroke={PINE} strokeWidth="2.1" />
          <path d="M18 21C13 20 11 16 12 13C16 13 18 16 18 21Z" fill={LEAF_LIGHT} />
          <path d="M18 18C23 18 25 14 24 11C20 11 18 14 18 18Z" fill={LEAF} />
        </g>
      );
    case "flower-small":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 32V20" fill="none" stroke={PINE} strokeWidth="2" />
          <circle cx="18" cy="11" r="4" fill={CREAM} />
          <circle cx="23" cy="15" r="4" fill={PINK} />
          <circle cx="21" cy="20" r="4" fill={CREAM} />
          <circle cx="15" cy="20" r="4" fill={PINK} />
          <circle cx="13" cy="15" r="4" fill={CREAM} />
          <circle cx="18" cy="16" r="3.4" fill={WARM} />
        </g>
      );
    case "green-leaf":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 28C8 14 18 7 28 8C29 18 22 28 8 28Z" fill={LEAF} />
          <path d="M9 27C15 21 21 15 25 11" fill="none" stroke={PINE_DARK} strokeWidth="1.3" />
          <path d="M16 20L15 15M20 17L24 17" fill="none" stroke={PINE_DARK} strokeWidth="1.1" />
        </g>
      );
    case "yellow-leaf":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 28C8 14 18 7 28 8C29 18 22 28 8 28Z" fill={WARM} />
          <path d="M9 27C15 21 21 15 25 11" fill="none" stroke={WOOD} strokeWidth="1.3" />
        </g>
      );
    case "dry-leaf":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 27C11 16 19 11 29 14C25 24 17 29 7 27Z" fill="#c98e5b" />
          <path d="M9 26C15 21 21 18 26 16" fill="none" stroke={WOOD} strokeWidth="1.2" />
          <path d="M18 14L20 11M24 15L27 12" fill="none" stroke={SNOW} strokeWidth="1.6" />
        </g>
      );
    case "maple-leaf":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 32V22" fill="none" stroke={WOOD} strokeWidth="1.8" />
          <path d="M18 6L21 12L28 11L24 17L29 21L21 22L18 25L15 22L7 21L12 17L8 11L15 12Z" fill={BERRY} />
          <path d="M18 22V12M18 18L13 15M18 18L23 15" fill="none" stroke={CREAM} strokeWidth="1" opacity="0.55" />
        </g>
      );
    case "pinwheel":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 16V33" fill="none" stroke={WOOD} strokeWidth="2.2" />
          <g className="sm-spin">
            <path d="M18 15L18 6C23 7 25 11 18 15Z" fill={BERRY} />
            <path d="M18 15L27 15C26 20 22 22 18 15Z" fill={WARM} />
            <path d="M18 15L18 24C13 23 11 19 18 15Z" fill={SKY} />
            <path d="M18 15L9 15C10 10 14 8 18 15Z" fill={LEAF_LIGHT} />
            <circle cx="18" cy="15" r="2.2" fill={CREAM} />
          </g>
        </g>
      );
    case "chestnut":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 9C25 12 29 19 26 26C24 29 12 29 10 26C7 19 11 12 18 9Z" fill={WOOD} />
          <path d="M10 24C13 21 23 21 26 24C25 28 11 28 10 24Z" fill="#d9b793" />
          <path d="M15 14C14 16 14 18 14 19" fill="none" stroke={CREAM} strokeWidth="1.4" opacity="0.6" />
        </g>
      );
    case "acorn":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 7V11" fill="none" stroke={WOOD} strokeWidth="2" />
          <path d="M11 16C11 24 14 29 18 30C22 29 25 24 25 16Z" fill="#c98e5b" />
          <path d="M9 16C9 11 13 9 18 9C23 9 27 11 27 16Z" fill={WOOD} />
          <path d="M12 13H24M14 11H22" fill="none" stroke={INK} strokeWidth="0.9" opacity="0.45" />
        </g>
      );
    case "pine-snow":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="15.5" y="25" width="5" height="7" rx="1.5" fill={WOOD} />
          <path d="M18 6L28 20H22L29 27H7L14 20H8Z" fill={PINE} />
          <path d="M18 6L22 12C20 13 18 11 16 13L14 12Z" fill={SNOW} />
          <path d="M11 20C13 21 15 19 18 21C21 19 23 21 25 20L22 17H14Z" fill={SNOW} opacity="0.9" />
          <circle cx="15" cy="23" r="1.4" fill={BERRY} stroke="none" />
          <circle cx="21.5" cy="18" r="1.3" fill={BERRY} stroke="none" />
        </g>
      );
    case "snow-pine":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="15" y="26" width="6" height="6" rx="1.5" fill={WOOD} />
          <path d="M18 4L29 19H23L31 28H5L13 19H7Z" fill={PINE_DARK} />
          <path d="M18 4L23 11C21 12 18 10 15 12L13 11Z" fill={SNOW} />
          <path d="M9 19C12 20 15 18 18 20C21 18 24 20 27 19L23 15H13Z" fill={SNOW} />
          <circle cx="14" cy="24" r="1.8" fill={opts.lit ? WARM : BERRY} />
          <circle cx="22" cy="23" r="1.6" fill={opts.lit ? "#ffe79c" : WARM} />
        </g>
      );
    case "snow-pile":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 30C6 22 12 20 18 21C24 20 30 22 31 30Z" fill={SNOW} />
          <path d="M11 25C14 23 17 23 19 25" fill="none" stroke="#c8dce6" strokeWidth="1.4" />
        </g>
      );
    case "snowman":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="24.5" r="7.2" fill={SNOW} />
          <circle cx="18" cy="14" r="5.2" fill={SNOW} />
          <path d="M12.5 18.5C15 20.5 21 20.5 23.5 18.5" fill="none" stroke={BERRY} strokeWidth="2.8" />
          <path d="M22 19L24 24" fill="none" stroke={BERRY} strokeWidth="2.4" />
          <circle cx="16.2" cy="13.2" r="0.9" fill={INK} stroke="none" />
          <circle cx="19.8" cy="13.2" r="0.9" fill={INK} stroke="none" />
          <path d="M18 14.5L22.5 15.5L18 16.5Z" fill={ORANGE} strokeWidth="1" />
          <circle cx="18" cy="23" r="1" fill={INK} stroke="none" />
          <circle cx="18" cy="26.5" r="1" fill={INK} stroke="none" />
        </g>
      );
    case "puddle":
      return (
        <g stroke={SKY} strokeWidth="1.5" strokeLinecap="round" fill="none">
          <ellipse cx="18" cy="27" rx="12" ry="4.5" fill="#d8edf7" stroke="#7cb0cc" />
          <ellipse cx="18" cy="27" rx="6" ry="2.2" className="sm-ripple" />
          <path d="M18 10C15 15 14 17 18 19C22 17 21 15 18 10Z" fill={SKY} stroke={INK} strokeWidth="1.2" />
        </g>
      );
    case "mushroom":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <rect x="14" y="20" width="8" height="10" rx="3" fill={CREAM} />
          <path d="M7 21C7 12 12 8 18 8C24 8 29 12 29 21Z" fill={BERRY} />
          <circle cx="14" cy="14" r="2.2" fill={CREAM} stroke="none" />
          <circle cx="22" cy="16" r="1.8" fill={CREAM} stroke="none" />
          <circle cx="18.5" cy="11.5" r="1.2" fill={CREAM} stroke="none" />
        </g>
      );
    case "ladybug":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="18" cy="22" rx="8.5" ry="7" fill={BERRY} />
          <path d="M18 15V29" fill="none" />
          <path d="M13 15C13 11 23 11 23 15Z" fill={INK} />
          <circle cx="14.5" cy="21" r="1.4" fill={INK} stroke="none" />
          <circle cx="21.5" cy="21" r="1.4" fill={INK} stroke="none" />
          <circle cx="15.5" cy="25" r="1.1" fill={INK} stroke="none" />
          <circle cx="20.5" cy="25" r="1.1" fill={INK} stroke="none" />
        </g>
      );
    case "butterfly":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="sm-flutter">
          <ellipse cx="12" cy="15" rx="6" ry="5" fill={WARM} />
          <ellipse cx="24" cy="15" rx="6" ry="5" fill={WARM} />
          <ellipse cx="13" cy="22" rx="4.2" ry="3.8" fill={PINK} />
          <ellipse cx="23" cy="22" rx="4.2" ry="3.8" fill={PINK} />
          <rect x="16.8" y="12" width="2.4" height="13" rx="1.2" fill={WOOD} />
        </g>
      );
    case "willow":
      return (
        <g strokeLinecap="round" fill="none">
          <path d="M9 6C11 16 10 24 8 31" stroke={PINE} strokeWidth="1.8" />
          <path d="M18 5C20 14 19 22 17 29" stroke={LEAF} strokeWidth="1.7" />
          <path d="M27 7C26 15 27 22 25 28" stroke={PINE} strokeWidth="1.6" />
          <ellipse cx="10" cy="15" rx="2.6" ry="1.3" fill={LEAF_LIGHT} stroke={INK} strokeWidth="0.9" />
          <ellipse cx="19" cy="13" rx="2.5" ry="1.2" fill={LEAF_LIGHT} stroke={INK} strokeWidth="0.9" />
          <ellipse cx="18" cy="22" rx="2.4" ry="1.2" fill={LEAF} stroke={INK} strokeWidth="0.9" />
          <ellipse cx="26" cy="17" rx="2.4" ry="1.2" fill={LEAF_LIGHT} stroke={INK} strokeWidth="0.9" />
        </g>
      );
    case "qingtuan":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="18" cy="27" rx="11" ry="3.5" fill={CREAM} />
          <circle cx="14" cy="23" r="4.8" fill={PINE} />
          <circle cx="22" cy="23" r="4.8" fill={LEAF} />
          <circle cx="18" cy="18" r="4.8" fill={PINE} />
          <circle cx="16.5" cy="16.5" r="1.2" fill={CREAM} stroke="none" opacity="0.45" />
        </g>
      );
    case "kite-tiny":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 6L26 15L18 24L10 15Z" fill={CREAM} />
          <path d="M18 6V24M10 15H26" fill="none" opacity="0.5" />
          <path d="M18 24C16 28 21 30 19 33" fill="none" stroke={SKY} strokeWidth="1.5" />
        </g>
      );
    case "tea-bud":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 30V14" fill="none" stroke={PINE} strokeWidth="2" />
          <path d="M18 19C12 18 10 13 12 9C16 10 18 14 18 19Z" fill={LEAF_LIGHT} />
          <path d="M18 17C24 16 26 11 24 8C20 9 18 13 18 17Z" fill={LEAF} />
        </g>
      );
    case "tea-pot-plant":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M11 21H25L23 31H13Z" fill={ORANGE} />
          <rect x="9.5" y="18.5" width="17" height="3.2" rx="1.4" fill="#c97a46" />
          <path d="M18 18V12M18 15C13 14 12 10 13 8C16 8 18 11 18 15Z" fill={LEAF} />
          <circle cx="23" cy="14" r="1.4" fill={SKY} stroke="none" />
        </g>
      );
    case "green-wheat":
    case "gold-wheat": {
      const col = id === "gold-wheat" ? WARM : LEAF_LIGHT;
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 32C15 22 18 14 21 8" fill="none" stroke={id === "gold-wheat" ? "#c2923d" : PINE} strokeWidth="1.9" />
          <ellipse cx="16.5" cy="19" rx="2.4" ry="3.8" transform="rotate(-25 16.5 19)" fill={col} />
          <ellipse cx="20.5" cy="16" rx="2.4" ry="3.8" transform="rotate(20 20.5 16)" fill={col} />
          <ellipse cx="18.5" cy="12" rx="2.2" ry="3.6" transform="rotate(-15 18.5 12)" fill={col} />
          <ellipse cx="22.5" cy="10" rx="2.1" ry="3.4" transform="rotate(25 22.5 10)" fill={col} />
        </g>
      );
    }
    case "straw-hat":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="18" cy="24" rx="13" ry="4" fill={WARM} />
          <path d="M11 23C11 15 14 12 18 12C22 12 25 15 25 23Z" fill="#f3d58d" />
          <path d="M11 20.5C15 22 21 22 25 20.5" fill="none" stroke={BERRY} strokeWidth="2.4" />
        </g>
      );
    case "dew-drop":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 7C12 16 10 20 10 23.5C10 28 13.6 31 18 31C22.4 31 26 28 26 23.5C26 20 24 16 18 7Z" fill={SKY} />
          <path d="M14.5 22C14.5 24 15.5 25.5 17 26" fill="none" stroke={CREAM} strokeWidth="1.6" />
        </g>
      );
    case "sun":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round">
          <circle cx="18" cy="18" r="7.5" fill={WARM} />
          <path d="M18 5V8M18 28V31M5 18H8M28 18H31M9 9L11.2 11.2M24.8 24.8L27 27M27 9L24.8 11.2M11.2 24.8L9 27" stroke={ORANGE} strokeWidth="2" />
        </g>
      );
    case "sunflower":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 32V19" fill="none" stroke={PINE} strokeWidth="2.2" />
          <circle cx="18" cy="15" r="8.2" fill={WARM} strokeDasharray="3.2 2.1" strokeWidth="3.2" stroke={ORANGE} />
          <circle cx="18" cy="15" r="6.5" fill={WARM} />
          <circle cx="18" cy="15" r="4" fill={WOOD} />
        </g>
      );
    case "watermelon":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 19C7 27 12 31 18 31C24 31 29 27 30 19Z" fill={PINE} />
          <path d="M8 19C9 25 13 28 18 28C23 28 27 25 28 19Z" fill={CREAM} stroke="none" />
          <path d="M9.5 19C10.5 24 13.8 26.5 18 26.5C22.2 26.5 25.5 24 26.5 19Z" fill={BERRY} stroke="none" />
          <circle cx="14.5" cy="22" r="1" fill={INK} stroke="none" />
          <circle cx="18" cy="23.8" r="1" fill={INK} stroke="none" />
          <circle cx="21.5" cy="22" r="1" fill={INK} stroke="none" />
        </g>
      );
    case "mini-fan":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="15.5" y="22" width="5" height="9" rx="2" fill={CREAM} />
          <ellipse cx="18" cy="31" rx="6" ry="2" fill={SKY} />
          <circle cx="18" cy="15" r="9" fill="#e8f3f8" />
          <g className="sm-spin">
            <ellipse cx="18" cy="11" rx="2.2" ry="4" fill={SKY} stroke="none" />
            <ellipse cx="22" cy="17" rx="2.2" ry="4" transform="rotate(120 22 17)" fill={SKY} stroke="none" />
            <ellipse cx="14" cy="17" rx="2.2" ry="4" transform="rotate(240 14 17)" fill={SKY} stroke="none" />
          </g>
          <circle cx="18" cy="15" r="2" fill={CREAM} />
        </g>
      );
    case "popsicle":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="16" y="23" width="4" height="9" rx="1.5" fill="#d9b282" />
          <rect x="11" y="7" width="14" height="17" rx="6.5" fill={PINK} />
          <path d="M11 16C14 14 22 18 25 16V18C25 22 22 24 18 24C14 24 11 22 11 18Z" fill={WARM} stroke="none" />
          <path d="M14.5 11V16" fill="none" stroke={CREAM} strokeWidth="1.5" opacity="0.65" />
        </g>
      );
    case "ice-cube":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="13" width="16" height="16" rx="4" fill="#d4eaf5" />
          <path d="M13 17H19M13 21H16" fill="none" stroke={SNOW} strokeWidth="1.8" />
          <path d="M27 25C25.5 27.5 25.5 29 27 30C28.5 29 28.5 27.5 27 25Z" fill={SKY} stroke="none" />
        </g>
      );
    case "palm-fan":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 32V20" fill="none" stroke={WOOD} strokeWidth="2.4" />
          <path d="M18 7C25 7 29 12 28 19C26 23 22 25 18 24C14 25 10 23 8 19C7 12 11 7 18 7Z" fill={WARM} />
          <path d="M18 11V23M13 13L18 22M23 13L18 22" fill="none" stroke={WOOD} strokeWidth="1" opacity="0.55" />
        </g>
      );
    case "reed":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 32C13 22 15 15 18 8" fill="none" stroke="#9e8762" strokeWidth="1.6" />
          <path d="M23 32C23 24 22 18 20 12" fill="none" stroke="#9e8762" strokeWidth="1.5" />
          <ellipse cx="18" cy="11" rx="2.6" ry="5.2" transform="rotate(14 18 11)" fill="#ebe0c9" />
          <ellipse cx="21" cy="16" rx="2.2" ry="4.5" transform="rotate(-12 21 16)" fill="#ebe0c9" />
        </g>
      );
    case "osmanthus":
      return (
        <g stroke={INK} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 29C12 22 19 16 27 12" fill="none" stroke={PINE} strokeWidth="1.8" />
          <circle cx="15" cy="18" r="2.2" fill={WARM} />
          <circle cx="20" cy="15" r="2.4" fill="#f6d87d" />
          <circle cx="22" cy="20" r="2" fill={WARM} />
          <circle cx="18" cy="22" r="1.8" fill={ORANGE} />
          <circle cx="25" cy="14" r="1.8" fill={WARM} />
        </g>
      );
    case "persimmon":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="18" cy="21" rx="10" ry="8.5" fill={ORANGE} />
          <path d="M13 13C15 11 21 11 23 13L18 16Z" fill={PINE} />
          <path d="M18 9V13" fill="none" stroke={WOOD} strokeWidth="2" />
          <path d="M12.5 19C12 21 12.5 23 14 24.5" fill="none" stroke={CREAM} strokeWidth="1.4" opacity="0.55" />
        </g>
      );
    case "scarf":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 14C12 10 24 10 28 14C28 19 24 21 18 21C12 21 8 19 8 14Z" fill={BERRY} />
          <path d="M19 19L23 30H28L24 19Z" fill={BERRY} />
          <path d="M12 14.5C15 16 21 16 24 14.5" fill="none" stroke={CREAM} strokeWidth="1.4" />
          <path d="M23.5 30V32M25.5 30V32M27.5 30V32" stroke={CREAM} strokeWidth="1.2" />
        </g>
      );
    case "yarn-ball":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" fill="none">
          <circle cx="18" cy="20" r="9" fill={WARM} />
          <path d="M11 16C16 14 21 17 25 22" />
          <path d="M10 22C15 20 20 23 24 26" />
          <path d="M16 11C18 16 16 22 14 28" />
          <path d="M25 26C28 28 31 27 32 24" stroke={WOOD} />
        </g>
      );
    case "dumpling-bowl":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 20H30C29 28 24 31 18 31C12 31 7 28 6 20Z" fill={SKY} />
          <path d="M9 20C9 15 14 14 18 16C20 14 27 14 27 20Z" fill={CREAM} />
          <path d="M11 18.5C13 16 16 16 17.5 18.5M19 18C21 15.5 24 15.5 26 18" fill="none" stroke={INK} strokeWidth="1" opacity="0.5" />
        </g>
      );
    case "tangyuan-bowl":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 20H30C29 28 24 31 18 31C12 31 7 28 6 20Z" fill={BERRY} />
          <ellipse cx="18" cy="20" rx="11.5" ry="2.6" fill="#fbe8c8" />
          <circle cx="14" cy="18.5" r="3.4" fill={SNOW} />
          <circle cx="22" cy="18.5" r="3.4" fill={PINK} />
          <circle cx="18" cy="16.5" r="3.4" fill={SNOW} />
        </g>
      );
    case "ice-crystal":
      return (
        <g stroke="#5a94b5" strokeWidth="1.8" strokeLinecap="round">
          <path d="M18 6V30M6 18H30M9.5 9.5L26.5 26.5M26.5 9.5L9.5 26.5" />
          <circle cx="18" cy="18" r="3.2" fill={SNOW} stroke="#5a94b5" strokeWidth="1.4" />
        </g>
      );
    case "hot-drink":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M25 18H28C30 18 30 24 28 24H25" fill="none" strokeWidth="1.8" />
          <path d="M9 15H25V26C25 29 22 31 17 31C12 31 9 29 9 26Z" fill={CREAM} />
          <ellipse cx="17" cy="15" rx="8" ry="2.1" fill={WOOD} />
          <path d="M13 11C13 9 15 9 15 7M19 11C19 9 21 9 21 7" fill="none" stroke="#c8dce6" strokeWidth="1.4" className="sm-steam" />
        </g>
      );
    case "igloo":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 29C5 16 11 10 18 10C25 10 31 16 31 29Z" fill={SNOW} />
          <path d="M6 21H30M9 15H27M18 10V15M13 15V21M23 15V21" fill="none" stroke="#bcd4e2" strokeWidth="1.1" />
          <path d="M14 29C14 22 22 22 22 29Z" fill={WARM} />
        </g>
      );
    default:
      return null;
  }
}
