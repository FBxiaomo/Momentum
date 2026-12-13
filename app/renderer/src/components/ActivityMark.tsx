import { useId, useLayoutEffect, useRef } from "react";
import { motionAllowed } from "../lib/material-motion";
import { motionSeconds, type MarkAction } from "./activity-motion";
import { ARROW_FULL_POINTS, FOOT_POINTS, SHOULDER_POINTS } from "./momentum-geometry";

const once = new Set<MarkAction>(["branch", "stop", "done", "error", "cancel"]);
function smooth(value: number) {
  const x = Math.min(1, Math.max(0, value));
  return x * x * (3 - 2 * x);
}

// The approved lab uses a 60-unit drawing, 100% amplitude and 35% rebound.
export function markPose(action: MarkAction, t: number) {
  const wave = Math.sin(Math.PI * t) ** 2, sin = Math.sin(2 * Math.PI * t);
  const at = (a: number, b: number) => smooth((t - a) / (b - a));
  const pulse = (a: number, b: number, c: number) => at(a, b) * (1 - at(b, c));
  const spring = (a: number, b: number, c: number) => pulse(a, b, c) - .112 * pulse(b, c, Math.min(1, c + .13));
  let x = 0, y = 0, rotation = 0, scale = 1, lx = 0, ly = 0, fx = 0, fy = 0;
  let alpha = 1, ghost = 0, scan = 0, stroke = 0, branch = 0;
  let light = once.has(action) ? pulse(0, .24, .99) : .55 + .45 * wave;
  switch (action) {
    case "search":
      rotation = 15 * sin * Math.sin(Math.PI * t);
      y = -1.1 * wave;
      break;
    case "read":
      scan = at(0, .14) * (1 - at(.85, 1));
      light = .18;
      break;
    case "code": {
      const a = pulse(.02, .22, .49), b = pulse(.14, .34, .60), c = pulse(.27, .5, .77);
      lx = -5 * a; ly = 5 * a; fx = fy = 5 * b;
      x = -6 * c; y = 8 * c - 1.05 * pulse(.77, .83, .96);
      ghost = .13 * wave;
      break;
    }
    case "run": {
      const d = 18 * (at(.24, .62) - at(.62, .92)) - 4 * pulse(0, .2, .34);
      x = d * .74; y = -d; lx = -2.5 * pulse(.23, .45, .75); ly = -lx;
      alpha = 1 - pulse(.4, .61, .9); ghost = .18 * wave; stroke = .6 * pulse(.14, .52, .87);
      break;
    }
    case "write":
      stroke = pulse(0, .14, 1);
      light = .12 + .8 * at(.55, .77) * (1 - at(.85, 1));
      break;
    case "team":
      lx = -5 * wave; ly = -4 * wave * sin; fx = 5 * wave; fy = 5 * wave * sin;
      x = 3 * wave; y = -5 * wave; rotation = 6 * wave * sin;
      break;
    case "compact": {
      const d = spring(.02, .44, .84);
      lx = 5 * d; fx = -lx; x = -3 * d; y = -x; scale = 1 - .16 * d;
      break;
    }
    case "branch":
      branch = pulse(.08, .38, .94); x = 2 * wave; y = -x;
      break;
    case "wait":
      y = -3.5 * pulse(0, .32, 1); light = .24 + .68 * wave;
      break;
    case "retry": {
      const d = pulse(0, .35, .78) - .38 * pulse(.56, .76, 1);
      x = -6 * d; y = 7 * d; rotation = -5 * d;
      break;
    }
    case "stop":
      x = 4 * pulse(0, .22, 1); y = -5 * pulse(0, .22, 1);
      break;
    case "done": {
      const d = spring(0, .35, .76);
      x = 4.5 * d; y = -6 * d; ly = 1.5 * d;
      break;
    }
    case "error":
      y = 5 * pulse(0, .42, 1); rotation = 5 * wave;
      break;
    case "cancel":
      lx = 4 * wave; fx = -lx; y = 3 * wave; scale = 1 - .14 * wave;
      break;
  }
  const fade = action === "write" ? .74 * pulse(0, .1, .93) : .48 * scan;
  return { x, y, rotation, scale, lx, ly, fx, fy, alpha, ghost, scan, stroke, branch, light, fade,
    branchAngle: -65 * at(.08, .8), wave, dash: action === "write" ? 100 - 100 * at(0, .8) : 22 - 125 * t };
}

function set(el: Element, key: string, value: string | number) {
  if (el.getAttribute(key) !== String(value)) el.setAttribute(key, String(value));
}

function renderFrame(svg: SVGSVGElement, action: MarkAction, t: number, amount: number) {
  const [, ghost, left, foot, arrow, effects, extra] = svg.children;
  const p = markPose(action, t);
  const move = (el: Element, x: number, y: number, angle = 0, scale = p.scale) => {
    const k = 1 + (scale - 1) * amount;
    set(el, "transform", "translate(" + x * amount + " " + y * amount + ") rotate(" + angle * amount + " 30 42) translate(30 30) scale(" + k + ") translate(-30 -30)");
  };
  move(left!, p.lx, p.ly);
  move(foot!, p.fx, p.fy);
  move(arrow!, p.x, p.y, p.rotation);
  set(ghost!, "opacity", p.ghost * amount);
  set(left!, "opacity", 1 - p.fade * amount);
  set(foot!, "opacity", 1 - p.fade * amount);
  set(arrow!, "opacity", 1 - (1 - p.alpha + p.fade) * amount);
  set(arrow!.lastElementChild!, "opacity", p.light * amount);
  const scan = effects!.firstElementChild!, draw = effects!.lastElementChild!;
  set(scan, "opacity", p.scan * amount);
  if (p.scan) set(scan, "y", -25 + 85 * t);
  set(draw, "opacity", p.stroke * amount);
  if (p.stroke) {
    set(draw, "stroke-dasharray", action === "write" ? "100 100" : "22 120");
    set(draw, "stroke-dashoffset", p.dash);
  }
  set(extra!, "opacity", p.branch * .86 * amount);
  if (p.branch) move(extra!, -6 * p.wave, -5 * p.wave, p.branchAngle, 1);
}

export function ActivityMark({ action, size }: { action: MarkAction; size: number }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const ref = useRef<SVGSVGElement>(null);
  const previous = useRef<{ action: MarkAction; t: number; amount: number } | undefined>(undefined);
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return;
    if (!motionAllowed(svg as unknown as HTMLElement)) {
      renderFrame(svg, action, 0, 0);
      return;
    }
    const old = previous.current;
    const start = performance.now(), duration = motionSeconds[action] * 1000;
    let frame = 0;
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - start);
      const entering = elapsed - (old ? 126 : 0);
      const progress = Math.max(0, entering / duration);
      const single = once.has(action);
      const current = old && entering < 0
        ? { ...old, amount: old.amount * (1 - (elapsed / 126) ** 2.6) }
        : { action, t: single ? Math.min(1, progress) : progress % 1, amount: 1 - (1 - Math.min(1, entering / 154)) ** 3 };
      previous.current = current;
      renderFrame(svg, current.action, current.t, current.amount);
      if (!single || progress < 1) frame = requestAnimationFrame(tick);
    };
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const stop = () => {
      cancelAnimationFrame(frame);
      renderFrame(svg, action, 0, 0);
    };
    media?.addEventListener?.("change", stop);
    tick(start);
    return () => {
      cancelAnimationFrame(frame);
      media?.removeEventListener?.("change", stop);
    };
  }, [action]);
  const shapes = <><polygon points={SHOULDER_POINTS}/><polygon points={ARROW_FULL_POINTS}/><polygon points={FOOT_POINTS}/></>;
  const gradient = "url(#brand-" + id + ")";
  return <svg ref={ref} className="momentum-mark" data-momentum-mark="true" data-activity={action} aria-hidden="true" width={size} height={size} viewBox="0 0 60 60" fill="currentColor">
    <defs>
      <linearGradient id={"brand-" + id} x1="0" y1="1" x2="1" y2="0">
        <stop stopColor="var(--mom-brand-violet)"/><stop offset="1" stopColor="var(--mom-brand-rose)"/>
      </linearGradient>
      <linearGradient id={"scan-" + id} x2="0" y2="1">
        <stop stopColor="var(--mom-brand-violet)" stopOpacity="0"/><stop offset=".5" stopColor="var(--mom-brand-violet)"/><stop offset="1" stopColor="var(--mom-brand-rose)" stopOpacity="0"/>
      </linearGradient>
      <clipPath id={"shape-" + id}>{shapes}</clipPath>
    </defs>
    <g opacity="0">{shapes}</g>
    <polygon points={SHOULDER_POINTS}/>
    <polygon points={FOOT_POINTS}/>
    <g><polygon points={ARROW_FULL_POINTS}/><polygon points={ARROW_FULL_POINTS} fill={gradient} opacity="0"/></g>
    <g clipPath={"url(#shape-" + id + ")"}>
      <rect width="60" height="25" fill={"url(#scan-" + id + ")"} opacity="0"/>
      <path d="M6 54L16 14L30 39L54 12M49 34L44 53" pathLength="100" stroke={gradient} strokeWidth="18" fill="none" opacity="0"/>
    </g>
    <polygon points={ARROW_FULL_POINTS} fill={gradient} opacity="0"/>
  </svg>;
}
