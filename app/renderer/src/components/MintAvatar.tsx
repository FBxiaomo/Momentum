import type { ActivityMotion } from "./activity-motion";
import { MomentumMark } from "./MomentumMark";

interface MintAvatarProps {
  size?: number;
  animated?: boolean;
  idleMotion?: boolean;
  motion?: ActivityMotion;
  className?: string;
}

/**
 * xMo 头像：采用 Momentum「B · 切隙」品牌色思考标志（静止态为纯正单色，自动随主题适配浅/深色）。
 * - animated=true：柔雾红紫品牌色「切隙原形飞出」循环动效；
 * - animated 由 true → false：顺势停靠 54% 拼合点并平滑退火回纯正单色。
 */
export function MintAvatar({ size = 40, animated = false, motion, idleMotion = false, className }: MintAvatarProps) {
  const classes = className && className.split(/\s+/).includes("mint-avatar")
    ? className
    : className
      ? `mint-avatar ${className}`
      : "mint-avatar";

  return (
    <div className={classes} style={{ width: size, height: size }}>
      <MomentumMark size={size} idleMotion={idleMotion} animated={motion ? motion === "think" : animated}
        action={motion && motion !== "idle" && motion !== "think" ? motion : undefined} />
    </div>
  );
}
