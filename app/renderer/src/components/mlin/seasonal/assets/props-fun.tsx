import type { ScenePropId } from "../types";
import type { PropRenderOptions } from "./props-nature";

const INK = "#3c3b36";
const PINE = "#4d7c60";
const LEAF = "#6fa36a";
const CREAM = "#f7f3ea";
const BERRY = "#c85a53";
const GOLD = "#efc05f";
const ORANGE = "#e39155";
const WOOD = "#9c7051";
const SKY = "#8ec0dc";
const PINK = "#e8a5ad";

/** 趣味与纪念日原创手绘 SVG 物件（viewBox="0 0 36 36"） */
export function renderFunProp(id: ScenePropId, opts: PropRenderOptions = {}): JSX.Element | null {
  switch (id) {
    case "catnip":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 31V15" stroke={PINE} strokeWidth="2" />
          <path d="M18 23C11 22 9 16 12 13C16 14 18 18 18 23Z" fill={LEAF} />
          <path d="M18 20C25 19 27 13 24 10C20 11 18 15 18 20Z" fill={PINE} />
          <circle cx="18" cy="12" r="2.6" fill="#c39bd3" />
        </g>
      );
    case "mini-crown":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 25L9 13L14.5 18L18 11L21.5 18L27 13L29 25Z" fill={GOLD} />
          <circle cx="18" cy="21" r="1.6" fill={BERRY} stroke="none" />
        </g>
      );
    case "bone":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 16H24V22H12Z" fill={CREAM} stroke="none" />
          <circle cx="10.5" cy="16" r="3.4" fill={CREAM} />
          <circle cx="10.5" cy="22" r="3.4" fill={CREAM} />
          <circle cx="25.5" cy="16" r="3.4" fill={CREAM} />
          <circle cx="25.5" cy="22" r="3.4" fill={CREAM} />
          <rect x="11" y="16" width="14" height="6" fill={CREAM} stroke="none" />
        </g>
      );
    case "mini-cat-visitor":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="sm-peek">
          <path d="M10 18L12 10L16 15H20L24 10L26 18C27 25 23 29 18 29C13 29 9 25 10 18Z" fill={ORANGE} />
          <circle cx="15" cy="20" r="1.1" fill={INK} stroke="none" />
          <circle cx="21" cy="20" r="1.1" fill={INK} stroke="none" />
          <path d="M16.5 22.5Q18 24 19.5 22.5" fill="none" strokeWidth="1.2" />
        </g>
      );
    case "mini-dog-visitor":
    case "animal-visitor":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="sm-peek">
          <ellipse cx="11" cy="19" rx="3.2" ry="5.6" fill={WOOD} />
          <ellipse cx="25" cy="19" rx="3.2" ry="5.6" fill={WOOD} />
          <circle cx="18" cy="20" r="7.5" fill="#e8cba3" />
          <circle cx="15.2" cy="19" r="1.1" fill={INK} stroke="none" />
          <circle cx="20.8" cy="19" r="1.1" fill={INK} stroke="none" />
          <ellipse cx="18" cy="22" rx="1.6" ry="1.2" fill={INK} stroke="none" />
        </g>
      );
    case "pillow":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 14C12 12 24 12 29 14C31 19 31 24 29 28C24 30 12 30 7 28C5 24 5 19 7 14Z" fill={SKY} />
          <path d="M12 18C15 20 21 20 24 18" fill="none" stroke={CREAM} strokeWidth="1.4" />
        </g>
      );
    case "sleep-bubble":
      return (
        <g stroke="#6c99b5" strokeWidth="1.3" fill="none">
          <circle cx="18" cy="18" r="8" fill="#e6f2f8" opacity="0.85" />
          <circle cx="15.5" cy="15" r="2" fill={CREAM} stroke="none" />
          <circle cx="24" cy="26" r="2.2" fill="#e6f2f8" />
        </g>
      );
    case "coffee-cup":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M24 18H27C29.5 18 29.5 24 27 24H24" fill="none" strokeWidth="1.8" />
          <path d="M9 15H24V26C24 29 21 31 16.5 31C12 31 9 29 9 26Z" fill={CREAM} />
          <ellipse cx="16.5" cy="15" rx="7.5" ry="2" fill={WOOD} />
          <path d="M13 11C13 9 15 9 15 7M19 11C19 9 21 9 21 7" fill="none" stroke="#b7a79a" strokeWidth="1.3" className="sm-steam" />
        </g>
      );
    case "teapot":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="18" cy="22" rx="9" ry="7.5" fill={PINE} />
          <path d="M26 20L31 16" stroke={PINE} strokeWidth="3.4" />
          <path d="M10 19C6 19 6 25 10 25" fill="none" strokeWidth="1.8" />
          <circle cx="18" cy="13.5" r="2.4" fill={GOLD} />
        </g>
      );
    case "chocolate-bar":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="10" width="18" height="20" rx="2.5" fill={WOOD} />
          <path d="M9 17H27M9 23.5H27M15 10V30M21 10V30" fill="none" stroke="#755038" strokeWidth="1.2" />
          <path d="M9 22L27 20V30H9Z" fill={GOLD} opacity="0.7" />
        </g>
      );
    case "mini-pc":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="7" y="11" width="22" height="15" rx="2.5" fill="#46525c" />
          <rect x="9.5" y="13.5" width="17" height="10" rx="1" fill="#2a343c" stroke="none" />
          <path d="M12.5 18.5L15.5 20.5L12.5 22.5" fill="none" stroke="#9be7c4" strokeWidth="1.5" />
          <rect x="17" y="21" width="4.5" height="1.6" fill="#9be7c4" stroke="none" className="sm-cursor" />
          <path d="M13 29H23" strokeWidth="2.4" />
        </g>
      );
    case "lightbulb":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="15" r="8" fill={opts.lit === false ? "#eee6c9" : "#ffe680"} />
          <rect x="14" y="23" width="8" height="5" rx="1.6" fill="#aeb8bd" />
          <path d="M18 3V5M7 15H5M31 15H29M10 7L11.5 8.5M26 7L24.5 8.5" stroke={GOLD} strokeWidth="1.6" />
        </g>
      );
    case "blocks-house":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 17L18 8L29 17Z" fill={BERRY} />
          <rect x="9" y="17" width="18" height="13" rx="1.5" fill={CREAM} />
          <rect x="15" y="22" width="6" height="8" rx="1" fill={SKY} />
          <rect x="11" y="19" width="3.5" height="3.5" fill={GOLD} stroke="none" />
          <rect x="21.5" y="19" width="3.5" height="3.5" fill={LEAF} stroke="none" />
        </g>
      );
    case "cake-candle": {
      const years = opts.variantDay && opts.variantDay > 0 ? opts.variantDay : 1;
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="7" y="19" width="22" height="11" rx="3" fill={PINK} />
          <path d="M7 22C10 24 13 20 16 22C19 24 22 20 25 22C27 23 28 22 29 22V19C29 17 27 16 25 16H11C9 16 7 17 7 19Z" fill={CREAM} />
          <rect x="16.5" y="10" width="3" height="6.5" rx="0.8" fill={GOLD} />
          <path d="M18 6C16.5 8 16.5 9.5 18 10C19.5 9.5 19.5 8 18 6Z" fill={ORANGE} stroke="none" />
          <text x="18" y="27.5" textAnchor="middle" fontSize="6.5" fontWeight="700" fill={CREAM} stroke="none">{years}</text>
        </g>
      );
    }
    default:
      return null;
  }
}
