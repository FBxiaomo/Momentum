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

/** Squad 空态保留独立的品牌标识。普通新对话由 WelcomeStage 直接挂载灵感光场。 */
export function MomentumBrandGlow({ size = 88, className, session, active = true }: MomentumBrandGlowProps): JSX.Element {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "") || "0";
  const brandGradId = `mom-brand-grad-${uid}`;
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

        {/* 轮廓内缓缓游走的柔和受光面 */}
        <g mask={`url(#${shapeMaskId})`} className="momentum-hero-inner-lights">
          <g className="momentum-hero-inner-light momentum-hero-inner-light--primary">
            <circle cx="30" cy="30" r="26" fill={`url(#${lightSoftId})`} />
          </g>
        </g>
      </svg>
    </div>
  );
}
