import { useEffect, useLayoutEffect, useId, useRef, useState, type CSSProperties } from "react";
import { ActivityMark } from "./ActivityMark";
import type { MarkAction } from "./activity-motion";
import { ARROW_FULL_POINTS, FOOT_POINTS, SHOULDER_POINTS } from "./momentum-geometry";
import { motionAllowed } from "../lib/material-motion";
import { attachIdleMark } from "./idle-mark-motion";
import "./idle-mark-motion.css";

// Momentum「B · 切隙」标志在 60×60 坐标系中的精确多边形与光滑贝塞尔飞行轨迹
const ARROW_SHAFT_OUT_POINTS = "27,42 43,18 65,-11 73,-5 47,25 34,44";
const ARROW_CAP_POINTS = "35,18 37,10 57,10 53,31 46,31 47,25 43,18";
const FLIGHT_PATH_D =
  "M 4.10 64.60 L 14.56 18.42 Q 16.20 11.20 19.51 17.82 L 27.29 33.38 Q 30.60 40.00 35.28 34.27 L 69.60 -7.70";

const LOOP_DURATION_MS = 2000;
/** 0.54 处为轨迹与斜切箭帽、右脚像素级拼合的完美停靠点 */
const DOCK_OFFSET = 0.54;
const COOLING_DURATION_MS = 680;

const KF_TRAIL: Keyframe[] = [
  { offset: 0.00, strokeDasharray: "0.0 1200", strokeDashoffset: "-38.0", opacity: 0.00 },
  { offset: 0.02, strokeDasharray: "0.0 1200", strokeDashoffset: "-51.6", opacity: 0.50 },
  { offset: 0.04, strokeDasharray: "6.5 1200", strokeDashoffset: "-64.6", opacity: 1.00 },
  { offset: 0.06, strokeDasharray: "25.8 1200", strokeDashoffset: "-75.0", opacity: 1.00 },
  { offset: 0.09, strokeDasharray: "54.9 1200", strokeDashoffset: "-89.8", opacity: 1.00 },
  { offset: 0.12, strokeDasharray: "87.9 1200", strokeDashoffset: "-99.2", opacity: 1.00 },
  { offset: 0.15, strokeDasharray: "126.8 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.21, strokeDasharray: "197.5 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.25, strokeDasharray: "246.0 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.30, strokeDasharray: "312.7 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.35, strokeDasharray: "383.6 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.40, strokeDasharray: "458.8 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.44, strokeDasharray: "530.3 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.50, strokeDasharray: "638.1 1200", strokeDashoffset: "-100.0", opacity: 1.00 },
  { offset: 0.53, strokeDasharray: "677.6 1200", strokeDashoffset: "-101.3", opacity: 1.00 },
  { offset: 0.54, strokeDasharray: "684.1 1200", strokeDashoffset: "-104.9", opacity: 1.00 },
  { offset: 0.56, strokeDasharray: "686.3 1200", strokeDashoffset: "-118.0", opacity: 1.00 },
  { offset: 0.59, strokeDasharray: "674.6 1200", strokeDashoffset: "-148.2", opacity: 1.00 },
  { offset: 0.62, strokeDasharray: "649.6 1200", strokeDashoffset: "-198.0", opacity: 1.00 },
  { offset: 0.65, strokeDasharray: "585.0 1200", strokeDashoffset: "-293.9", opacity: 1.00 },
  { offset: 0.68, strokeDasharray: "499.5 1200", strokeDashoffset: "-411.1", opacity: 1.00 },
  { offset: 0.71, strokeDasharray: "398.9 1200", strokeDashoffset: "-538.4", opacity: 1.00 },
  { offset: 0.74, strokeDasharray: "265.4 1200", strokeDashoffset: "-691.2", opacity: 1.00 },
  { offset: 0.78, strokeDasharray: "117.9 1200", strokeDashoffset: "-854.1", opacity: 1.00 },
  { offset: 0.80, strokeDasharray: "49.0 1200", strokeDashoffset: "-923.0", opacity: 1.00 },
  { offset: 0.82, strokeDasharray: "0.0 1200", strokeDashoffset: "-977.7", opacity: 0.75 },
  { offset: 0.84, strokeDasharray: "0.0 1200", strokeDashoffset: "-1000.0", opacity: 0.25 },
  { offset: 0.86, strokeDasharray: "0.0 1200", strokeDashoffset: "-1000.0", opacity: 0.00 },
  { offset: 1.00, strokeDasharray: "0.0 1200", strokeDashoffset: "-1000.0", opacity: 0.00 },
];

const KF_CAP: Keyframe[] = [
  { offset: 0.00, transform: "translate(-20.47px, 24.41px) scale(0.74)", opacity: 0.00 },
  { offset: 0.39, transform: "translate(-20.47px, 24.41px) scale(0.74)", opacity: 0.00 },
  { offset: 0.40, transform: "translate(-20.47px, 24.41px) scale(0.78)", opacity: 0.22 },
  { offset: 0.42, transform: "translate(-17.16px, 20.99px) scale(0.90)", opacity: 0.68 },
  { offset: 0.44, transform: "translate(-13.91px, 17.02px) scale(1.00)", opacity: 1.00 },
  { offset: 0.47, transform: "translate(-8.99px, 10.99px) scale(1.00)", opacity: 1.00 },
  { offset: 0.50, transform: "translate(-4.46px, 5.46px) scale(1.00)", opacity: 1.00 },
  { offset: 0.53, transform: "translate(-0.89px, 1.09px) scale(1.00)", opacity: 1.00 },
  { offset: 0.54, transform: "translate(0.00px, 0.00px) scale(1.00)", opacity: 1.00 },
  { offset: 0.56, transform: "translate(1.34px, -1.64px) scale(1.00)", opacity: 1.00 },
  { offset: 0.59, transform: "translate(2.96px, -3.62px) scale(1.00)", opacity: 1.00 },
  { offset: 0.62, transform: "translate(5.14px, -6.28px) scale(1.00)", opacity: 1.00 },
  { offset: 0.65, transform: "translate(7.88px, -9.63px) scale(1.00)", opacity: 1.00 },
  { offset: 0.68, transform: "translate(10.67px, -13.05px) scale(1.00)", opacity: 1.00 },
  { offset: 0.71, transform: "translate(13.00px, -15.90px) scale(0.97)", opacity: 0.91 },
  { offset: 0.74, transform: "translate(14.69px, -17.97px) scale(0.94)", opacity: 0.64 },
  { offset: 0.76, transform: "translate(15.64px, -19.13px) scale(0.92)", opacity: 0.36 },
  { offset: 0.78, transform: "translate(16.04px, -19.62px) scale(0.90)", opacity: 0.00 },
  { offset: 0.80, transform: "translate(-20.47px, 24.41px) scale(0.74)", opacity: 0.00 },
  { offset: 1.00, transform: "translate(-20.47px, 24.41px) scale(0.74)", opacity: 0.00 },
];

const KF_FOOT: Keyframe[] = [
  { offset: 0.00, opacity: 0 },
  { offset: 0.38, opacity: 0 },
  { offset: 0.48, opacity: 0.45 },
  { offset: 0.54, opacity: 0.88 },
  { offset: 0.58, opacity: 0.56 },
  { offset: 0.72, opacity: 0.14 },
  { offset: 0.82, opacity: 0 },
  { offset: 1.00, opacity: 0 },
];

export interface MomentumMarkProps {
  /** 渲染尺寸（px），等比映射到 60×60 viewBox */
  size?: number;
  /** 是否处于思考活跃态；从 true 变为 false 时自动执行「顺势停靠 54% → 无感退火回纯色」收尾动画 */
  animated?: boolean;
  action?: MarkAction;
  /** Opt in only for the visible conversation avatar, not other brand marks. */
  idleMotion?: boolean;
  className?: string;
  style?: CSSProperties;
  /** 传 label 时作为有语义图标（role=img），否则视为装饰（aria-hidden） */
  label?: string;
}

/**
 * Momentum「B · 切隙」品牌色思考动效标志组件：
 * - 思考态（animated=true）：柔雾红紫品牌色「切隙原形飞出」循环动效（2.0s）；
 * - 停止思考（animated true → false）：顺势加速跑到 54% 拼合停靠点，1 帧无感接棒品牌原形后平滑退火回纯正单色；
 * - 静止态（idle / prefers-reduced-motion）：展示纯正单色完整轮廓。
 */
export function MomentumMark({
  size = 14,
  animated = false,
  action,
  idleMotion = false,
  className,
  style,
  label,
}: MomentumMarkProps): JSX.Element {
  const [flying, setFlying] = useState(false);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "") || "0";
  const brandGradId = `mom-brand-${uid}`;
  const exitGradId = `mom-out-${uid}`;
  const slitMaskId = `mom-slit-${uid}`;

  const svgRef = useRef<SVGSVGElement>(null);
  const trailRef = useRef<SVGPathElement>(null);
  const capRef = useRef<SVGGElement>(null);
  const footRef = useRef<SVGPolygonElement>(null);

  const stateRef = useRef<"idle" | "playing" | "docking" | "docked" | "cooling">("idle");
  const loopAnimsRef = useRef<Animation[]>([]);
  const rafRef = useRef<number | null>(null);
  const coolRafRef = useRef<number | null>(null);
  const coolTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sessionTokenRef = useRef(0);

  useEffect(() => {
    const svg = svgRef.current;
    const trail = trailRef.current;
    const cap = capRef.current;
    const foot = footRef.current;
    if (!svg || !trail || !cap || !foot) return;

    const setState = (next: "idle" | "playing" | "docking" | "docked" | "cooling") => {
      stateRef.current = next;
      svg.dataset.state = next;
      if (next === "playing" || next === "idle") setFlying(next === "playing");
    };

    const cancelAll = () => {
      sessionTokenRef.current += 1;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (coolRafRef.current !== null) {
        cancelAnimationFrame(coolRafRef.current);
        coolRafRef.current = null;
      }
      if (coolTimerRef.current !== null) {
        clearTimeout(coolTimerRef.current);
        coolTimerRef.current = null;
      }
      for (const a of loopAnimsRef.current) {
        try { a.cancel(); } catch { /* 忽略已释放动画 */ }
      }
      loopAnimsRef.current = [];
    };

    const enterCoolingPhase = (token: number) => {
      if (token !== sessionTokenRef.current) return;
      // 第 1 步：切入 docked（品牌色完整原形 100%，单色层 0%，与 54% 动态帧像素级重合）
      setState("docked");
      void svg.getBoundingClientRect();

      // 第 2 步：下一帧切入 cooling，触发 650ms 品牌色 → 纯正单色平滑退火
      coolRafRef.current = requestAnimationFrame(() => {
        coolRafRef.current = null;
        if (token !== sessionTokenRef.current) return;
        setState("cooling");

        coolTimerRef.current = setTimeout(() => {
          coolTimerRef.current = null;
          if (token !== sessionTokenRef.current) return;
          for (const a of loopAnimsRef.current) {
            try { a.cancel(); } catch { /* 忽略已释放动画 */ }
          }
          loopAnimsRef.current = [];
          setState("idle");
        }, COOLING_DURATION_MS);
      });
    };

    const canAnimate = typeof trail.animate === "function" && motionAllowed(svg as unknown as HTMLElement);

    if (animated) {
      if (!canAnimate) {
        cancelAll();
        setState("idle");
        return;
      }
      if (stateRef.current === "playing" && loopAnimsRef.current.length > 0) return;
      cancelAll();
      setState("playing");

      // motion-allow: continuous loop
      const opts: KeyframeAnimationOptions = { duration: LOOP_DURATION_MS, iterations: Infinity, easing: "linear" };
      loopAnimsRef.current = [
        trail.animate(KF_TRAIL, opts),
        cap.animate(KF_CAP, opts),
        foot.animate(KF_FOOT, opts),
      ];
      const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
      const stop = () => { cancelAll(); setState("idle"); };
      media?.addEventListener?.("change", stop);
      return () => media?.removeEventListener?.("change", stop);
    }

    // animated === false：若正在 playing，顺势停靠到 54% 并退火回纯色
    if (stateRef.current === "playing" && loopAnimsRef.current.length > 0 && canAnimate) {
      const token = ++sessionTokenRef.current;
      setState("docking");

      const master = loopAnimsRef.current[0]!;
      const rawTime = typeof master.currentTime === "number" ? master.currentTime : 0;
      const cycleIdx = Math.floor(rawTime / LOOP_DURATION_MS);
      const progress = (rawTime % LOOP_DURATION_MS) / LOOP_DURATION_MS;
      const targetCycle = progress <= DOCK_OFFSET ? cycleIdx : cycleIdx + 1;
      const targetTime = (targetCycle + DOCK_OFFSET) * LOOP_DURATION_MS;
      const rate = progress <= DOCK_OFFSET ? 1.25 : 1.65;

      for (const a of loopAnimsRef.current) {
        a.playbackRate = rate;
      }

      const tick = () => {
        if (token !== sessionTokenRef.current) return;
        const now = typeof master.currentTime === "number" ? master.currentTime : targetTime;
        if (now >= targetTime) {
          rafRef.current = null;
          for (const a of loopAnimsRef.current) {
            a.currentTime = targetTime;
            a.pause();
          }
          enterCoolingPhase(token);
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
      return;
    }

    if (stateRef.current === "docking" || stateRef.current === "docked" || stateRef.current === "cooling") {
      return;
    }

    cancelAll();
    setState("idle");
  }, [animated]);

  // 组件卸载时彻底释放 rAF、定时器与 WAAPI 动画
  useEffect(() => () => {
    sessionTokenRef.current += 1;
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    if (coolRafRef.current !== null) cancelAnimationFrame(coolRafRef.current);
    if (coolTimerRef.current !== null) clearTimeout(coolTimerRef.current);
    for (const a of loopAnimsRef.current) {
      try { a.cancel(); } catch { /* 忽略 */ }
    }
    loopAnimsRef.current = [];
  }, []);

  // Start only after the existing flight has fully docked and cooled.
  // Layout cleanup removes the idle pose before a real working state paints.
  const idleEnabled = idleMotion && !animated && !action && !flying;
  useLayoutEffect(() => {
    if (!idleEnabled || !svgRef.current) return;
    return attachIdleMark(svgRef.current);
  }, [idleEnabled]);

  // Keep the original flight mounted until it reaches its 54% dock and cools.
  if (action && !animated && !flying) return <ActivityMark action={action} size={size} />;

  return (
    <svg
      ref={svgRef}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 60 60"
      width={size}
      height={size}
      fill="none"
      className={className ? `momentum-mark ${className}` : "momentum-mark"}
      style={style}
      data-momentum-mark="true"
      data-state="idle"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {label && <title>{label}</title>}
      <defs>
        {/* 柔雾红紫品牌色渐变（浅/深色主题由 CSS 变量 --mom-brand-violet / --mom-brand-rose 控制） */}
        <linearGradient id={brandGradId} x1="8" y1="52" x2="58" y2="6" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--mom-brand-violet)" />
          <stop offset="55%" stopColor="var(--mom-brand-rose)" />
          <stop offset="100%" stopColor="var(--mom-brand-violet)" />
        </linearGradient>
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
      {idleMotion && <>
        <linearGradient id={`mom-idle-glint-${uid}`} gradientUnits="userSpaceOnUse" x1="0" y1="54" x2="33" y2="6">
          <stop offset="0%" stopColor="var(--mom-brand-violet)" stopOpacity="0"/>
          <stop offset="48%" stopColor="var(--mom-brand-violet)" stopOpacity=".68"/>
          <stop offset="62%" stopColor="var(--mom-brand-rose)" stopOpacity=".8"/>
          <stop offset="100%" stopColor="var(--mom-brand-rose)" stopOpacity="0"/>
        </linearGradient>
        <radialGradient id={`mom-idle-halo-${uid}`}>
          <stop stopColor="var(--mom-brand-rose)" stopOpacity=".35"/>
          <stop offset="60%" stopColor="var(--mom-brand-violet)" stopOpacity=".13"/>
          <stop offset="100%" stopColor="var(--mom-brand-violet)" stopOpacity="0"/>
        </radialGradient>
        <clipPath id={`mom-idle-clip-${uid}`}>
          <polygon points={SHOULDER_POINTS}/>
          <polygon points={ARROW_FULL_POINTS}/>
          <polygon points={FOOT_POINTS}/>
        </clipPath>
      </>}
      </defs>

      {/* 层1：思考态柔雾红紫动态飞行层 */}
      <g className="mom-motion">
        <g className="mom-ghost" fill="currentColor">
          <polygon points={SHOULDER_POINTS} />
          <polygon points={ARROW_FULL_POINTS} />
          <polygon points={FOOT_POINTS} />
        </g>
        <polygon ref={footRef} className="mom-foot-echo" points={FOOT_POINTS} fill="var(--mom-brand-violet)" />
        <g mask={`url(#${slitMaskId})`}>
          <path
            ref={trailRef}
            className="mom-trail-slit"
            d={FLIGHT_PATH_D}
            pathLength={1000}
            stroke={`url(#${brandGradId})`}
            strokeWidth="11.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>
        <g ref={capRef} className="mom-arrow-slit" fill="var(--mom-brand-rose)">
          <polygon points={ARROW_CAP_POINTS} />
        </g>
      </g>

      {/* 层2：停靠瞬间的品牌色完整原形（与 54% 动态帧像素级重合） */}
      <g className="mom-dock-brand">
        <polygon points={SHOULDER_POINTS} fill={`url(#${brandGradId})`} />
        <polygon points={ARROW_FULL_POINTS} fill={`url(#${brandGradId})`} />
        <polygon points={FOOT_POINTS} fill="var(--mom-brand-violet)" />
      </g>

      {/* 层3：最终纯正单色原形 */}
      <g className="mom-dock-mono" fill="currentColor">
        <g className="mom-idle-whole">
          <polygon points={SHOULDER_POINTS} />
          <polygon className="mom-idle-arrow" points={ARROW_FULL_POINTS} />
          <polygon className="mom-idle-foot" points={FOOT_POINTS} />
          {idleMotion && <>
            <g className="mom-idle-pulse">
              <circle cx="47" cy="20" r="15" fill={`url(#mom-idle-halo-${uid})`}/>
              <polygon points={ARROW_FULL_POINTS} fill="var(--mom-brand-violet)" opacity=".67"/>
              <path d="M37 10H57L53 31" fill="none" stroke="var(--mom-brand-rose)" strokeWidth="1.05" opacity=".65"/>
            </g>
            <g clipPath={`url(#mom-idle-clip-${uid})`}>
              <rect className="mom-idle-sheen" x="-22" y="-3" width="83" height="66" fill={`url(#mom-idle-glint-${uid})`}/>
            </g>
          </>}
        </g>
      </g>
    </svg>
  );
}
