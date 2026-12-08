import { MomentumMark } from "./MomentumMark";

interface MintAvatarProps {
  size?: number;
  className?: string;
}

/**
 * xMo 头像：采用 Momentum「B · 切隙」单色矢量标志（自动随主题文字色适配浅色/深色）。
 * - 静态态（历史消息 / 设置页 / prefers-reduced-motion）：展示完整三段式 B · 切隙轮廓；
 * - 活跃态（祖先容器带 .mint-live）：触发「切隙原形飞出」循环动效（见 index.css）。
 */
export function MintAvatar({ size = 40, className }: MintAvatarProps) {
  const classes = className && className.split(/\s+/).includes("mint-avatar")
    ? className
    : className
      ? `mint-avatar ${className}`
      : "mint-avatar";

  return (
    <div className={classes} style={{ width: size, height: size }}>
      <MomentumMark size={size} />
    </div>
  );
}
