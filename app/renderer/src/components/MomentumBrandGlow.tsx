import { useId } from "react";
import { useSettingsStore } from "../stores/settings-store";
import { LightField } from "./light-field/LightField";

// Momentum「B · 切隙」品牌标志几何轮廓（60×60 viewBox，与 MomentumMark 同源）
const SHOULDER_POINTS = "3,51 12,11 22,11 32,29 26,37 17,24 11,51";
const ARROW_FULL_POINTS = "27,42 43,18 35,18 37,10 57,10 53,31 46,31 47,25 34,44";
const FOOT_POINTS = "44,37 52,33 48,51 40,51";

export interface MomentumBrandGlowProps {
  /** 图标主尺寸（px） */
  size?: number;
  session?: string;
  active?: boolean;
  className?: string;
}

/**
 * 新会话空态专用「B · 切隙」品牌炫光图标：
 * - 还原中间版品牌渐变色（蓝紫 → 紫粉 → 玫红）；
 * - 克制的同相移动微光：一道柔和主光源沿闭合轨道缓慢巡游，同步带动周围低饱和环境薄雾泛光，
 *   避免过曝霓虹感，保持静谧高级的呼吸与流动感。
 */
export function MomentumBrandGlow({ size = 88, className, session, active = true }: MomentumBrandGlowProps): JSX.Element {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "") || "0";
  const brandGradId = `mom-brand-grad-${uid}`;
  const bloomGradId = `mom-bloom-grad-${uid}`;
  const lightSoftId = `mom-light-soft-${uid}`;
  const frost = useSettingsStore(state => state.labsNewUi);
  const shapeMaskId = `mom-brand-mask-${uid}`;

  if (frost) return <LightField size={size} session={session ?? uid} active={active} />;

  return (
    <div
      className={className ? `momentum-hero-glow ${className}` : "momentum-hero-glow"}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {/* 1. 克制的广域薄雾泛光：两团低透明度柔光随移动光源方向缓缓漂移 */}
      <div className="momentum-hero-aura-field">
        <span className="momentum-hero-ambient momentum-hero-ambient--violet" />
        <span className="momentum-hero-ambient momentum-hero-ambient--rose" />
      </div>

      {/* 2. 细腻贴边柔光：承接图标边缘的柔和泛光过渡，不刺眼 */}
      <svg
        className="momentum-hero-bloom"
        viewBox="0 0 60 60"
        width={size}
        height={size}
        fill="none"
      >
        <defs>
          <linearGradient id={bloomGradId} x1="4" y1="56" x2="56" y2="6" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#6E56FF" />
            <stop offset="50%" stopColor="#B853C4" />
            <stop offset="100%" stopColor="#E65278" />
          </linearGradient>
        </defs>
        <g fill={`url(#${bloomGradId})`}>
          <polygon points={SHOULDER_POINTS} />
          <polygon points={ARROW_FULL_POINTS} />
          <polygon points={FOOT_POINTS} />
        </g>
      </svg>

      {/* 3. 主体矢量层：品牌渐变本体 + 轮廓内温润流动的单一高光微光 */}
      <svg
        className="momentum-hero-core"
        viewBox="0 0 60 60"
        width={size}
        height={size}
        fill="none"
      >
        <defs>
          {/* 中间版品牌主渐变（蓝紫 → 紫粉 → 玫红） */}
          <linearGradient id={brandGradId} x1="4" y1="56" x2="56" y2="6" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#725BFF" />
            <stop offset="40%" stopColor="#A255DC" />
            <stop offset="72%" stopColor="#CC53A8" />
            <stop offset="100%" stopColor="#E65479" />
          </linearGradient>

          {/* 内部柔和移动高光（低透明度、大羽化，掠过处呈现温润光泽而非刺眼白点） */}
          <radialGradient id={lightSoftId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FFF5FA" stopOpacity="0.42" />
            <stop offset="42%" stopColor="#E9D5FF" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#A855F7" stopOpacity="0" />
          </radialGradient>

          {/* 轮廓蒙版 */}
          <mask id={shapeMaskId} maskUnits="userSpaceOnUse" x="0" y="0" width="60" height="60">
            <rect x="0" y="0" width="60" height="60" fill="#000" />
            <polygon points={SHOULDER_POINTS} fill="#fff" />
            <polygon points={ARROW_FULL_POINTS} fill="#fff" />
            <polygon points={FOOT_POINTS} fill="#fff" />
          </mask>
        </defs>

        {/* 品牌渐变基底 */}
        <g fill={`url(#${brandGradId})`}>
          <polygon points={SHOULDER_POINTS} />
          <polygon points={ARROW_FULL_POINTS} />
          <polygon points={FOOT_POINTS} />
        </g>

        {/* 轮廓内缓缓游走的柔和受光面（与外部环境泛光严格同相） */}
        <g mask={`url(#${shapeMaskId})`} className="momentum-hero-inner-lights">
          <g className="momentum-hero-inner-light momentum-hero-inner-light--primary">
            <circle cx="30" cy="30" r="26" fill={`url(#${lightSoftId})`} />
          </g>
        </g>
      </svg>
    </div>
  );
}
