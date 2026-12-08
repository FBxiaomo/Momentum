import { useId, type CSSProperties } from "react";

// 「B · 切隙」标志在 60×60 坐标系中的精确多边形与光滑贝塞尔飞行轨迹
const SHOULDER_POINTS = "3,51 12,11 22,11 32,29 26,37 17,24 11,51";
const ARROW_FULL_POINTS = "27,42 43,18 35,18 37,10 57,10 53,31 46,31 47,25 34,44";
const ARROW_SHAFT_OUT_POINTS = "27,42 43,18 65,-11 73,-5 47,25 34,44";
const ARROW_CAP_POINTS = "35,18 37,10 57,10 53,31 46,31 47,25 43,18";
const FOOT_POINTS = "44,37 52,33 48,51 40,51";
const FLIGHT_PATH_D =
  "M 4.10 64.60 L 14.56 18.42 Q 16.20 11.20 19.51 17.82 L 27.29 33.38 Q 30.60 40.00 35.28 34.27 L 69.60 -7.70";

export interface MomentumMarkProps {
  /** 渲染尺寸（px），等比映射到 60×60 viewBox */
  size?: number;
  /** 直接开启动效（用于状态栏等独立场景）；也可由祖先 .mint-live 触发 */
  animated?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 传 label 时作为有语义图标（role=img），否则视为装饰（aria-hidden） */
  label?: string;
}

/**
 * Momentum「B · 切隙」单色矢量标志组件（支持「切隙原形飞出」思考动效）。
 * - 静态态：展示完整 B · 切隙三段式几何轮廓（肩部 / 箭头 / 右脚）。
 * - 活跃态（animated=true 或位于 .mint-live .mint-avatar 内）：
 *   保留原形斜切与中缝留白，沿 M 轨迹绘制后由斜切箭帽破空飞出右上角（默认周期 2.0s）。
 * - 通过 useId 为每个实例生成独立 mask/gradient ID，支持同页多实例并发渲染无串扰。
 */
export function MomentumMark({
  size = 14,
  animated = false,
  className,
  style,
  label,
}: MomentumMarkProps): JSX.Element {
  // 去除 React useId 可能带有的非字母数字字符，确保 SVG url(#...) 引用稳定
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "") || "0";
  const exitGradId = `mom-out-${uid}`;
  const slitMaskId = `mom-slit-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 60 60"
      width={size}
      height={size}
      fill="none"
      className={className ? `momentum-mark ${className}` : "momentum-mark"}
      style={style}
      data-momentum-mark="true"
      data-playing={animated ? "true" : undefined}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {label && <title>{label}</title>}
      <defs>
        {/* 右上破空柔边：沿 -50.7° 飞出方向平滑淡散，避免硬切边 */}
        <linearGradient
          id={exitGradId}
          x1="59"
          y1="5.5"
          x2="69.5"
          y2="-7.5"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#000" stopOpacity="0" />
          <stop offset="100%" stopColor="#000" stopOpacity="1" />
        </linearGradient>
        {/* 切隙原形蒙版：精确保留左肩斜切与切隙留白，并向右上打开飞出通道 */}
        <mask
          id={slitMaskId}
          maskUnits="userSpaceOnUse"
          x="-16"
          y="-20"
          width="96"
          height="92"
        >
          <rect x="-16" y="-20" width="96" height="92" fill="#000" />
          <polygon points={SHOULDER_POINTS} fill="#fff" />
          <polygon points={ARROW_SHAFT_OUT_POINTS} fill="#fff" />
          <rect x="-16" y="-20" width="96" height="92" fill={`url(#${exitGradId})`} />
        </mask>
      </defs>

      {/* 静态完整标志 */}
      <g className="mom-static" fill="currentColor">
        <polygon points={SHOULDER_POINTS} />
        <polygon points={ARROW_FULL_POINTS} />
        <polygon points={FOOT_POINTS} />
      </g>

      {/* 动效层：切隙原形轨迹 + 斜切箭帽沿杆破空飞出 */}
      <g className="mom-motion">
        {/* 低透明幽灵底轨：稳住 M 骨架与切隙识别度，循环间隙不闪空 */}
        <g className="mom-ghost" fill="currentColor">
          <polygon points={SHOULDER_POINTS} />
          <polygon points={ARROW_FULL_POINTS} />
          <polygon points={FOOT_POINTS} />
        </g>
        {/* 右脚轻呼应层 */}
        <polygon className="mom-foot-echo" points={FOOT_POINTS} fill="currentColor" />
        {/* 蒙版裁切的 M 轨迹流光 */}
        <g mask={`url(#${slitMaskId})`}>
          <path
            className="mom-trail-slit"
            d={FLIGHT_PATH_D}
            pathLength={1000}
            stroke="currentColor"
            strokeWidth="11.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        {/* 原形斜切箭帽：越过切隙后沿斜杆冲刺并破空飞出 */}
        <g className="mom-arrow-slit" fill="currentColor">
          <polygon points={ARROW_CAP_POINTS} />
        </g>
      </g>
    </svg>
  );
}
