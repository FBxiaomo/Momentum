import { transcriptionPaths, type VoiceMotion } from "./voice-transcription";

// 转写结束时只把时钟和电平历史交给文字的出场动效，绝不保留录音对象。
const motions = new WeakMap<HTMLElement, VoiceMotion>();
export function currentVoiceMotion(element: HTMLElement) {
  return motions.get(element);
}

export function playVoiceMotion(root: HTMLElement, motion: VoiceMotion, reduced: boolean) {
  const live = root.querySelector<SVGSVGElement>(".voice-live-wave");
  const wave = live?.querySelector("path");
  const ink = root.querySelector<SVGSVGElement>(".voice-transcription");
  if (!live || !wave || !ink) return;
  const veil = ink.querySelector(".voice-veil");
  const back = ink.querySelector(".voice-back");
  const middle = ink.querySelector(".voice-middle");
  const front = ink.querySelector(".voice-front");
  const lead = ink.querySelector(".voice-lead");
  const highlight = ink.querySelector(".voice-highlight");
  const trail = ink.querySelector(".voice-trail");
  let width = 18, liveWidth = 18, frame = 0;
  let blended = false;
  motions.set(root, motion);

  const draw = (now: number) => {
    const paths = transcriptionPaths(width, liveWidth, Math.max(0, now - motion.since), reduced, motion.envelope);
    if (!blended) {
      if (paths.live) wave.setAttribute("d", paths.live);
      wave.style.opacity = String(1 - paths.dissolve);
      ink.style.opacity = String(paths.ink);
      blended = paths.dissolve === 1;
    }
    veil?.setAttribute("d", paths.veil);
    lead?.setAttribute("offset", (paths.highlight - 0.19).toFixed(4));
    highlight?.setAttribute("offset", paths.highlight.toFixed(4));
    trail?.setAttribute("offset", (paths.highlight + 0.19).toFixed(4));
    back?.setAttribute("d", paths.back);
    middle?.setAttribute("d", paths.middle);
    front?.setAttribute("d", paths.front);
  };
  const resize = () => {
    width = Math.max(18, ink.clientWidth || 0);
    liveWidth = Math.max(18, live.clientWidth || 0);
    draw(performance.now());
  };
  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(live);
  observer.observe(ink);
  const tick = (now: number) => { draw(now); frame = window.requestAnimationFrame(tick); };
  if (!reduced) frame = window.requestAnimationFrame(tick);
  return () => {
    observer.disconnect();
    window.cancelAnimationFrame(frame);
    motions.delete(root);
    wave.style.removeProperty("opacity");
  };
}
