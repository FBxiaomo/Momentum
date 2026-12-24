import type { ScenePropId } from "../types";
import type { PropRenderOptions } from "./props-nature";

const INK = "#3c3b36";
const PINE = "#4d7c60";
const LEAF = "#6fa36a";
const CREAM = "#f7f3ea";
const SNOW = "#faf8f2";
const BERRY = "#c85a53";
const RED = "#d14e45";
const GOLD = "#efc05f";
const ORANGE = "#e39155";
const WOOD = "#9c7051";
const SKY = "#8ec0dc";
const PINK = "#e8a5ad";
const NAVY = "#3f5370";

/** 中国传统节日与国际公共节日原创手绘 SVG 物件（viewBox="0 0 36 36"） */
export function renderFestivalProp(id: ScenePropId, opts: PropRenderOptions = {}): JSX.Element | null {
  switch (id) {
    case "year-balloons": {
      const yy = String(opts.year ?? 2026).slice(-2);
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 24C12 28 14 31 16 33M23 24C24 28 22 31 20 33" fill="none" stroke={WOOD} />
          <ellipse cx="12.5" cy="15" rx="6.5" ry="8" fill={BERRY} />
          <ellipse cx="23.5" cy="16" rx="6.5" ry="8" fill={GOLD} />
          <text x="12.5" y="18.2" textAnchor="middle" fontSize="8" fontWeight="700" fill={CREAM} stroke="none">{yy[0]}</text>
          <text x="23.5" y="19.2" textAnchor="middle" fontSize="8" fontWeight="700" fill={INK} stroke="none">{yy[1]}</text>
        </g>
      );
    }
    case "confetti-pop":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 28L15 13L24 22Z" fill={GOLD} />
          <circle cx="22" cy="9" r="1.8" fill={BERRY} stroke="none" />
          <circle cx="27" cy="13" r="1.6" fill={SKY} stroke="none" />
          <rect x="24" y="6" width="3" height="3" rx="0.6" transform="rotate(20 25.5 7.5)" fill={LEAF} stroke="none" />
          <path d="M19 8L21 5M26 17L30 16" stroke={ORANGE} strokeWidth="1.6" />
        </g>
      );
    case "laba-porridge":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 19H30C29 28 24 31 18 31C12 31 7 28 6 19Z" fill={WOOD} />
          <ellipse cx="18" cy="19" rx="11.5" ry="3" fill="#e8cfa6" />
          <circle cx="14" cy="18.5" r="1.6" fill={BERRY} stroke="none" />
          <circle cx="19" cy="19.5" r="1.5" fill={PINE} stroke="none" />
          <circle cx="23" cy="18.2" r="1.4" fill={GOLD} stroke="none" />
          <circle cx="16.5" cy="17.2" r="1.3" fill={WOOD} stroke="none" />
        </g>
      );
    case "spoon":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 28L23 15" fill="none" stroke={CREAM} strokeWidth="3.2" />
          <path d="M12 28L23 15" fill="none" stroke={INK} strokeWidth="1.2" />
          <ellipse cx="25" cy="12.5" rx="4.5" ry="3.2" transform="rotate(-35 25 12.5)" fill={CREAM} />
        </g>
      );
    case "malt-candy":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="18" cy="24" rx="10" ry="6" fill={GOLD} />
          <path d="M11 22C14 19 22 19 25 22" fill="none" stroke={CREAM} strokeWidth="1.8" />
          <circle cx="13" cy="17" r="2.2" fill={CREAM} />
          <circle cx="23" cy="17" r="2.2" fill={CREAM} />
        </g>
      );
    case "lantern":
    case "lantern-duo": {
      const alt = (opts.variantDay ?? 0) % 2 === 1;
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-sway">
          <path d="M18 4V9" stroke={GOLD} strokeWidth="1.6" />
          <rect x="13" y="8.5" width="10" height="3" rx="1" fill={GOLD} />
          <ellipse cx="18" cy="19" rx={alt ? 7 : 9} ry="8" fill={RED} />
          <path d="M18 11V27M13 13C11 17 11 21 13 25M23 13C25 17 25 21 23 25" fill="none" stroke={GOLD} strokeWidth="1.1" opacity="0.8" />
          <rect x="14" y="26.5" width="8" height="2.6" rx="1" fill={GOLD} />
          <path d="M18 29V33" stroke={GOLD} strokeWidth="2" />
        </g>
      );
    }
    case "fu-plaque":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="18" height="18" rx="2.5" transform="rotate(45 18 18)" fill={RED} />
          <rect x="12" y="12" width="12" height="12" rx="1" transform="rotate(45 18 18)" fill="none" stroke={GOLD} strokeWidth="1.2" />
          <path d="M18 13V23M14 18H22M15 15H21M15 21H21" fill="none" stroke={GOLD} strokeWidth="1.5" />
        </g>
      );
    case "reunion-bowl":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 20H30C29 28 24 31 18 31C12 31 7 28 6 20Z" fill={RED} />
          <ellipse cx="18" cy="20" rx="11.5" ry="2.6" fill="#fbe8c8" />
          <circle cx="13" cy="18.5" r="2.8" fill={GOLD} />
          <circle cx="18" cy="17.5" r="2.8" fill={ORANGE} />
          <circle cx="23" cy="18.5" r="2.8" fill={LEAF} />
        </g>
      );
    case "firework-mini":
      return (
        <g strokeLinecap="round" strokeWidth="1.8" className="sm-firework">
          <path d="M18 6V11M18 21V26M8 16H13M23 16H28" stroke={GOLD} />
          <path d="M11 9L14.5 12.5M21.5 19.5L25 23M25 9L21.5 12.5M14.5 19.5L11 23" stroke={BERRY} />
          <circle cx="18" cy="16" r="2" fill={CREAM} />
        </g>
      );
    case "red-envelope":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="10" y="7" width="16" height="23" rx="2.5" fill={RED} />
          <path d="M10 13C14 17 22 17 26 13" fill="none" stroke={GOLD} strokeWidth="1.6" />
          <circle cx="18" cy="16" r="3.4" fill={GOLD} />
        </g>
      );
    case "ingot":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 21C8 17 13 18 18 18C23 18 28 17 30 21C29 27 24 29 18 29C12 29 7 27 6 21Z" fill={GOLD} />
          <ellipse cx="18" cy="17.5" rx="6" ry="3.8" fill="#f7d982" />
        </g>
      );
    case "candy-box":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="8" y="16" width="20" height="14" rx="4" fill={RED} />
          <path d="M8 21H28" stroke={GOLD} strokeWidth="1.6" />
          <circle cx="13.5" cy="14" r="3" fill={GOLD} />
          <circle cx="18.5" cy="13" r="3" fill={PINK} />
          <circle cx="23" cy="14.2" r="2.8" fill={LEAF} />
        </g>
      );
    case "lion-peek":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-peek">
          <circle cx="18" cy="22" r="8.5" fill={RED} />
          <circle cx="11" cy="15" r="3.2" fill={GOLD} />
          <circle cx="25" cy="15" r="3.2" fill={GOLD} />
          <path d="M12 25C15 27 21 27 24 25" fill="none" stroke={CREAM} strokeWidth="2.4" />
          <circle cx="15" cy="21" r="1.4" fill={CREAM} stroke="none" />
          <circle cx="21" cy="21" r="1.4" fill={CREAM} stroke="none" />
          <circle cx="18" cy="16" r="2" fill={GOLD} />
        </g>
      );
    case "rabbit-lantern":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-sway">
          <ellipse cx="14.5" cy="11" rx="2.4" ry="6" fill={CREAM} />
          <ellipse cx="21.5" cy="11" rx="2.4" ry="6" fill={CREAM} />
          <ellipse cx="18" cy="22" rx="8.5" ry="7" fill={CREAM} />
          <circle cx="15.5" cy="21" r="1.2" fill={BERRY} stroke="none" />
          <circle cx="20.5" cy="21" r="1.2" fill={BERRY} stroke="none" />
          <circle cx="18" cy="24" r="3.4" fill={GOLD} opacity="0.35" stroke="none" />
        </g>
      );
    case "dragon-horn":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 27C10 22 9 14 13 8C14 13 17 16 18 20C19 16 22 13 23 8C27 14 26 22 22 27Z" fill={GOLD} />
          <circle cx="18" cy="25" r="4" fill={RED} />
        </g>
      );
    case "cloud-auspicious":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 25C5 25 5 19 9 19C10 14 17 13 20 17C24 14 30 16 29 21C32 21 32 25 28 25Z" fill={CREAM} />
          <path d="M12 22C13 20 16 20 16 22M20 22C21 20 24 20 24 22" fill="none" stroke={GOLD} strokeWidth="1.4" />
        </g>
      );
    case "dragon-peek":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-peek">
          <path d="M10 29C10 18 13 12 18 12C23 12 26 18 26 29Z" fill={PINE} />
          <path d="M13 13L11 8M23 13L25 8" stroke={GOLD} strokeWidth="2.2" />
          <circle cx="15" cy="20" r="1.4" fill={CREAM} stroke="none" />
          <circle cx="21" cy="20" r="1.4" fill={CREAM} stroke="none" />
          <ellipse cx="18" cy="24" rx="4" ry="2.2" fill={GOLD} />
        </g>
      );
    case "zongzi":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8L29 27C29 29 27 30 18 30C9 30 7 29 7 27Z" fill={PINE} />
          <path d="M13 17L23 23M16 12L21 29" fill="none" stroke={CREAM} strokeWidth="1.5" />
        </g>
      );
    case "mugwort":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 31V11" fill="none" stroke={PINE} strokeWidth="2" />
          <path d="M18 22L10 17L18 18M18 22L26 17L18 18M18 16L12 11L18 12M18 16L24 11L18 12" fill={LEAF} />
        </g>
      );
    case "dragon-boat":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="sm-glide">
          <path d="M5 24C10 29 26 29 31 24L28 19H8Z" fill={RED} />
          <path d="M27 19L31 14L33 17L29 21" fill={GOLD} />
          <path d="M11 23H25" stroke={GOLD} strokeWidth="1.4" />
        </g>
      );
    case "magpie":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 24L4 28" stroke={NAVY} strokeWidth="2.4" />
          <ellipse cx="18" cy="21" rx="8.5" ry="6" fill={NAVY} />
          <path d="M13 24C16 26 21 26 24 23" fill={CREAM} stroke="none" />
          <circle cx="24" cy="15" r="4.2" fill={NAVY} />
          <circle cx="25" cy="14.5" r="0.9" fill={CREAM} stroke="none" />
          <path d="M28 15L32 16L28 17Z" fill={GOLD} />
        </g>
      );
    case "star-river":
      return (
        <g strokeLinecap="round">
          <path d="M6 27C13 20 22 15 30 9" fill="none" stroke={SKY} strokeWidth="4" opacity="0.45" />
          <circle cx="12" cy="22" r="2.6" fill={GOLD} />
          <circle cx="24" cy="14" r="2.6" fill={PINK} />
          <circle cx="18" cy="18" r="1.4" fill={CREAM} />
          <circle cx="28" cy="10" r="1.2" fill={GOLD} />
        </g>
      );
    case "moon":
      return (
        <g stroke={INK} strokeWidth="1.3">
          <circle cx="18" cy="16" r="10.5" fill="#f6dfa0" />
          <circle cx="14.5" cy="13" r="1.6" fill="#e6c470" stroke="none" />
          <circle cx="22" cy="19" r="2.2" fill="#e6c470" stroke="none" />
        </g>
      );
    case "mooncake":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="18" cy="23" rx="10" ry="7.5" fill="#d99a4e" />
          <circle cx="18" cy="22.5" r="5.5" fill="none" stroke="#a6682c" strokeWidth="1.3" strokeDasharray="2.5 1.8" />
          <path d="M15 22.5H21M18 19.5V25.5" fill="none" stroke="#a6682c" strokeWidth="1.3" />
        </g>
      );
    case "jade-rabbit":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-peek">
          <ellipse cx="14.5" cy="12" rx="2.4" ry="6.2" fill={SNOW} />
          <ellipse cx="21.5" cy="12" rx="2.4" ry="6.2" fill={SNOW} />
          <ellipse cx="18" cy="23" rx="7.5" ry="6.5" fill={SNOW} />
          <circle cx="15.5" cy="22" r="1" fill={BERRY} stroke="none" />
          <circle cx="20.5" cy="22" r="1" fill={BERRY} stroke="none" />
        </g>
      );
    case "chrysanthemum":
      return (
        <g stroke={INK} strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 32V20" stroke={PINE} strokeWidth="2" />
          <circle cx="18" cy="15" r="7.5" fill={GOLD} strokeDasharray="2.4 1.6" strokeWidth="3" stroke="#f7e29a" />
          <circle cx="18" cy="15" r="4.5" fill={GOLD} />
          <circle cx="18" cy="15" r="2.2" fill={ORANGE} />
        </g>
      );
    case "mini-hill":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 30C9 17 16 14 21 20C25 16 29 20 32 30Z" fill={PINE} />
          <path d="M11 22C13 19 16 19 18 22" fill="none" stroke={LEAF} strokeWidth="1.5" />
        </g>
      );
    case "dogwood":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round">
          <path d="M12 29L24 12" stroke={WOOD} strokeWidth="1.8" />
          <circle cx="16" cy="17" r="2.6" fill={BERRY} />
          <circle cx="22" cy="19" r="2.4" fill={BERRY} />
          <circle cx="21" cy="13" r="2.2" fill={RED} />
        </g>
      );
    case "rose":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 32V18" stroke={PINE} strokeWidth="2" />
          <path d="M18 25L12 22C12 20 15 20 18 23Z" fill={LEAF} />
          <circle cx="18" cy="14" r="6.5" fill={BERRY} />
          <path d="M15 14C15 11.5 21 11.5 21 14C21 16 17 16.5 16.5 14.5" fill="none" stroke={CREAM} strokeWidth="1.2" opacity="0.7" />
        </g>
      );
    case "envelope":
    case "greeting-envelope":
    case "thanks-card":
    case "dad-card":
    case "anniversary-card":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-card-lift">
          <rect x="6" y="13" width="24" height="17" rx="3" fill={CREAM} />
          <path d="M7 14L18 22L29 14" fill="none" stroke={INK} strokeWidth="1.4" />
          <path d="M18 19C16 16.5 13 18.5 18 22.5C23 18.5 20 16.5 18 19Z" fill={id === "dad-card" ? SKY : BERRY} stroke="none" />
        </g>
      );
    case "white-chocolate":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="8" y="11" width="20" height="19" rx="3" fill="#f5efe2" />
          <path d="M8 17.5H28M8 23.5H28M15 11V30M21 11V30" fill="none" stroke="#d9cbb0" strokeWidth="1.2" />
          <path d="M8 23L18 30H28V20Z" fill={SKY} opacity="0.45" stroke="none" />
        </g>
      );
    case "rainbow":
      return (
        <g fill="none" strokeWidth="2.8" strokeLinecap="round">
          <path d="M6 27A12 12 0 0 1 30 27" stroke={BERRY} />
          <path d="M9 27A9 9 0 0 1 27 27" stroke={GOLD} />
          <path d="M12 27A6 6 0 0 1 24 27" stroke={LEAF} />
          <path d="M15 27A3 3 0 0 1 21 27" stroke={SKY} />
        </g>
      );
    case "clover":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 32V20" stroke={PINE} strokeWidth="2" />
          <circle cx="14" cy="13" r="4" fill={LEAF} />
          <circle cx="22" cy="13" r="4" fill={LEAF} />
          <circle cx="14" cy="20" r="4" fill={PINE} />
          <circle cx="22" cy="20" r="4" fill={PINE} />
        </g>
      );
    case "easter-egg":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 8C12 11 9 18 10 24C11 29 14.5 31 18 31C21.5 31 25 29 26 24C27 18 24 11 18 8Z" fill={CREAM} />
          <path d="M10 19L13 17L16 20L19 17L22 20L26 18" fill="none" stroke={PINK} strokeWidth="2" />
          <path d="M11 25H25" stroke={SKY} strokeWidth="2.2" />
        </g>
      );
    case "chick":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-peek">
          <circle cx="18" cy="20" r="8" fill={GOLD} />
          <circle cx="15" cy="18.5" r="1.1" fill={INK} stroke="none" />
          <circle cx="21" cy="18.5" r="1.1" fill={INK} stroke="none" />
          <path d="M16.5 21L18 23.2L19.5 21Z" fill={ORANGE} />
          <path d="M18 12C17 9 19 8 20 11" fill="none" stroke={GOLD} strokeWidth="2.4" />
        </g>
      );
    case "surprise-box":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="18" width="18" height="12" rx="2.5" fill={SKY} />
          <path d="M8 14H28L25 18H11Z" fill={GOLD} />
          <path d="M18 18V30M18 14V9" stroke={BERRY} strokeWidth="2" />
          <circle cx="18" cy="8.5" r="3" fill={BERRY} />
        </g>
      );
    case "mustache":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 19C15 15 9 16 7 21C11 23 15 22 18 19Z" fill={INK} />
          <path d="M18 19C21 15 27 16 29 21C25 23 21 22 18 19Z" fill={INK} />
        </g>
      );
    case "pumpkin":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 9C18 6 20 6 21 7" fill="none" stroke={PINE} strokeWidth="2.2" />
          <ellipse cx="18" cy="21" rx="11" ry="8.5" fill={ORANGE} />
          <ellipse cx="18" cy="21" rx="5.5" ry="8.5" fill="#eb9f63" />
        </g>
      );
    case "jack-o-lantern":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 9V6" stroke={PINE} strokeWidth="2.4" />
          <ellipse cx="18" cy="21" rx="11" ry="8.5" fill={ORANGE} />
          <path d="M13 18L15.5 16L16 19Z" fill={GOLD} stroke="none" />
          <path d="M23 18L20.5 16L20 19Z" fill={GOLD} stroke="none" />
          <path d="M12.5 23.5C15 26 21 26 23.5 23.5" fill="none" stroke={GOLD} strokeWidth="2" />
        </g>
      );
    case "ghost-cute":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="sm-peek">
          <path d="M10 29V18C10 11 13.5 8 18 8C22.5 8 26 11 26 18V29C23 26.5 20.5 26.5 18 29C15.5 26.5 13 26.5 10 29Z" fill={SNOW} />
          <circle cx="15" cy="17" r="1.2" fill={INK} stroke="none" />
          <circle cx="21" cy="17" r="1.2" fill={INK} stroke="none" />
          <circle cx="13" cy="20" r="1.4" fill={PINK} stroke="none" opacity="0.7" />
          <circle cx="23" cy="20" r="1.4" fill={PINK} stroke="none" opacity="0.7" />
        </g>
      );
    case "stocking":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 9H23V22C23 26 20 29 15 29H12C9 29 8 25 11 23L13 21Z" fill={BERRY} />
          <rect x="12" y="7" width="12" height="5" rx="2.2" fill={SNOW} />
        </g>
      );
    case "candy-cane":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" fill="none">
          <path d="M14 14C14 8 22 8 22 14V29" stroke={SNOW} strokeWidth="5.5" />
          <path d="M14 14C14 8 22 8 22 14V29" stroke={BERRY} strokeWidth="5.5" strokeDasharray="3.2 3.2" />
        </g>
      );
    case "xmas-tree": {
      const lit = Boolean(opts.lit);
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="15" y="26.5" width="6" height="5.5" rx="1.2" fill={WOOD} />
          <path d="M18 6L27 18H22L29 27H7L14 18H9Z" fill={PINE} />
          <circle cx="18" cy="6" r="2.8" fill={lit ? "#ffe785" : GOLD} />
          <circle cx="15" cy="17" r="1.9" fill={lit ? "#ffe785" : BERRY} />
          <circle cx="21" cy="21" r="1.9" fill={lit ? "#ffd166" : GOLD} />
          <circle cx="13" cy="24" r="1.7" fill={lit ? "#9be7c4" : SKY} />
        </g>
      );
    }
    case "gift-box": {
      const open = Boolean(opts.opened);
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="17" width="18" height="13" rx="2.5" fill={BERRY} />
          <rect x="8" y={open ? "10" : "13"} width="20" height="5" rx="2" fill={BERRY} transform={open ? "rotate(-12 18 12)" : undefined} />
          <path d="M18 17V30" stroke={GOLD} strokeWidth="2.8" />
          <circle cx="15.5" cy="11.5" r="2.4" fill={GOLD} />
          <circle cx="20.5" cy="11.5" r="2.4" fill={GOLD} />
        </g>
      );
    }
    case "clock-midnight":
      return (
        <g stroke={INK} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="19" r="10.5" fill={CREAM} />
          <circle cx="18" cy="19" r="8.2" fill="none" stroke={GOLD} strokeWidth="1.3" />
          <path d="M18 19V13M18 19L15.5 14" stroke={INK} strokeWidth="1.8" />
          <circle cx="18" cy="19" r="1.4" fill={BERRY} stroke="none" />
        </g>
      );
    case "bouquet":
    case "carnation":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <path d="M13 18L18 31L23 18Z" fill="#e6cfa8" />
          <circle cx="14" cy="14" r="4" fill={PINK} />
          <circle cx="22" cy="14" r="4" fill={id === "carnation" ? BERRY : GOLD} />
          <circle cx="18" cy="11" r="4.2" fill={id === "carnation" ? PINK : BERRY} />
        </g>
      );
    case "watering-can":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 18H22V29H10Z" fill={SKY} />
          <path d="M22 23L29 17" stroke={SKY} strokeWidth="3.2" />
          <path d="M10 20C6 20 6 26 10 26" fill="none" strokeWidth="1.8" />
          <circle cx="30" cy="20" r="1.2" fill={SKY} stroke="none" />
        </g>
      );
    case "sapling":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 31V15" stroke={WOOD} strokeWidth="2.4" />
          <circle cx="18" cy="14" r="7" fill={LEAF} />
          <circle cx="14" cy="16" r="4.5" fill={PINE} />
          <circle cx="22" cy="16" r="4.5" fill={LEAF} />
        </g>
      );
    case "smile-face":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="19" r="10" fill={GOLD} />
          <circle cx="14.5" cy="17" r="1.2" fill={INK} stroke="none" />
          <circle cx="21.5" cy="17" r="1.2" fill={INK} stroke="none" />
          <path d="M13.5 21.5C15.5 24.5 20.5 24.5 22.5 21.5" fill="none" strokeWidth="1.6" />
        </g>
      );
    case "smile-flower":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="10" r="4" fill={PINK} />
          <circle cx="25" cy="15" r="4" fill={CREAM} />
          <circle cx="22" cy="23" r="4" fill={PINK} />
          <circle cx="14" cy="23" r="4" fill={CREAM} />
          <circle cx="11" cy="15" r="4" fill={PINK} />
          <circle cx="18" cy="17" r="5.5" fill={GOLD} />
          <path d="M15.8 18C17 19.6 19 19.6 20.2 18" fill="none" strokeWidth="1.3" />
        </g>
      );
    case "water-heart":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M18 28C9 21 9 12 14.5 12C16.5 12 17.5 13.5 18 14.5C18.5 13.5 19.5 12 21.5 12C27 12 27 21 18 28Z" fill={SKY} />
        </g>
      );
    case "mini-earth":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="18" r="10.5" fill={SKY} />
          <path d="M12 13C16 12 17 16 15 19C12 20 10 17 12 13Z" fill={LEAF} stroke="none" />
          <path d="M20 17C24 16 26 20 24 24C21 25 19 22 20 17Z" fill={PINE} stroke="none" />
        </g>
      );
    case "book-bookmark":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="8" y="10" width="20" height="19" rx="2.5" fill={PINE} />
          <rect x="11" y="12" width="14" height="15" rx="1" fill={CREAM} />
          <path d="M21 10V21L23 19L25 21V10" fill={BERRY} stroke={INK} strokeWidth="1" />
        </g>
      );
    case "hard-hat":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M8 23C8 14 12.5 10 18 10C23.5 10 28 14 28 23Z" fill={GOLD} />
          <rect x="6" y="22.5" width="24" height="3.8" rx="1.8" fill={ORANGE} />
          <path d="M18 10V22" stroke={ORANGE} strokeWidth="2.2" />
        </g>
      );
    case "tools-mini":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M11 27L23 15" stroke={WOOD} strokeWidth="3" />
          <path d="M21 10C24 8 27 11 25 14L27 16L24 19L22 17C19 18 17 15 19 12Z" fill="#9fb0ba" />
        </g>
      );
    case "balloons":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round">
          <path d="M14 21L18 32M22 20L18 32" stroke={WOOD} />
          <ellipse cx="14" cy="14" rx="5.5" ry="6.8" fill={BERRY} />
          <ellipse cx="22.5" cy="13" rx="5.5" ry="6.8" fill={SKY} />
          <ellipse cx="18" cy="18" rx="5" ry="6" fill={GOLD} />
        </g>
      );
    case "blocks-toy":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <rect x="7" y="20" width="10" height="10" rx="1.8" fill={SKY} />
          <rect x="19" y="20" width="10" height="10" rx="1.8" fill={GOLD} />
          <rect x="13" y="10" width="10" height="10" rx="1.8" fill={BERRY} />
        </g>
      );
    case "paper-plane":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="sm-glide">
          <path d="M6 19L30 11L21 27L17 20Z" fill={CREAM} />
          <path d="M17 20L30 11" fill="none" stroke={SKY} strokeWidth="1.3" />
        </g>
      );
    case "seedling-pot":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M11 21H25L23 30H13Z" fill={ORANGE} />
          <path d="M18 21V13" stroke={PINE} strokeWidth="2" />
          <path d="M18 16C13 15 11 11 13 9C16 9 18 12 18 16Z" fill={LEAF} />
          <path d="M18 16C23 15 25 11 23 9C20 9 18 12 18 16Z" fill={PINE} />
        </g>
      );
    case "shell":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 24C7 14 12 10 18 10C24 10 29 14 29 24L22 29H14Z" fill={PINK} />
          <path d="M18 10V29M12 13L15.5 29M24 13L20.5 29" fill="none" stroke={CREAM} strokeWidth="1.2" opacity="0.7" />
        </g>
      );
    case "crab":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" className="sm-crab">
          <ellipse cx="18" cy="22" rx="8" ry="5.5" fill={BERRY} />
          <path d="M11 19L7 14M25 19L29 14" stroke={BERRY} strokeWidth="2.8" />
          <circle cx="15" cy="18" r="1.4" fill={CREAM} />
          <circle cx="21" cy="18" r="1.4" fill={CREAM} />
          <circle cx="15" cy="18" r="0.6" fill={INK} stroke="none" />
          <circle cx="21" cy="18" r="0.6" fill={INK} stroke="none" />
        </g>
      );
    case "high-five-paws":
      return (
        <g stroke={INK} strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="13" cy="21" rx="4.8" ry="5.5" transform="rotate(-18 13 21)" fill={CREAM} />
          <ellipse cx="23" cy="21" rx="4.8" ry="5.5" transform="rotate(18 23 21)" fill={GOLD} />
          <circle cx="13" cy="22" r="2.2" fill={PINK} stroke="none" />
          <circle cx="23" cy="22" r="2.2" fill={PINK} stroke="none" />
          <path d="M18 8V12M14 10L16 12M22 10L20 12" stroke={ORANGE} strokeWidth="1.5" />
        </g>
      );
    case "chalkboard":
      return (
        <g stroke={INK} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <rect x="6" y="10" width="24" height="17" rx="2.5" fill={PINE} stroke={WOOD} strokeWidth="2.2" />
          <path d="M18 13L19.5 16.5L23 17L20.3 19.3L21 22.8L18 21L15 22.8L15.7 19.3L13 17L16.5 16.5Z" fill={GOLD} stroke="none" />
        </g>
      );
    default:
      return null;
  }
}
