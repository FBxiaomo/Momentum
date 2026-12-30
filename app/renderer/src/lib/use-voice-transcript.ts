import { useLayoutEffect, useRef, type RefObject } from "react";
import { motionAllowed, motionTiming } from "./material-motion";
import { appendVoiceTranscript } from "./voice-capture";
import { currentVoiceMotion, playVoiceMotion } from "./voice-motion";
import type { VoiceMotion } from "./voice-transcription";

interface Arrival {
  owner: string;
  before: string;
  after: string;
  height: number;
  source?: { host: HTMLElement; frame: HTMLElement; motion: VoiceMotion };
}

// 在草稿变化前接管当前动画的时钟和容器，文字入场时仍沿用原有轨迹。
function captureVoiceMotion(input: HTMLTextAreaElement): Arrival["source"] {
  const wave = input.closest(".input-card")?.querySelector<HTMLElement>('.voice-waveform[data-phase="transcribing"]');
  const host = wave?.parentElement;
  if (!wave || !host || host.tagName === "BUTTON") return;
  const motion = currentVoiceMotion(wave);
  if (!motion) return;
  const frame = wave.cloneNode(true) as HTMLElement;
  frame.className = "voice-handoff";
  return { host, frame, motion };
}

function reveal(input: HTMLTextAreaElement, arrival: Arrival) {
  const field = input.parentElement;
  if (!field || !input.clientWidth || !motionAllowed(input)) return;
  const timing = motionTiming(input);
  const style = getComputedStyle(input);
  const layer = document.createElement("div");
  layer.className = "voice-reveal";
  layer.setAttribute("aria-hidden", "true");
  // 只在视觉层分段。真实输入框始终保留全文及原生选择、粘贴和发送能力。
  for (const key of ["font", "line-height", "letter-spacing", "word-spacing", "tab-size", "padding",
    "word-break", "overflow-wrap", "white-space", "text-align", "direction", "color"]) {
    layer.style.setProperty(key, style.getPropertyValue(key));
  }
  // 保留分屏时的亚像素宽度，只扣除输入框滚动条的占位。
  layer.style.insetInlineEnd = Math.max(0, input.offsetWidth - input.clientWidth) + "px";
  layer.append(arrival.before);
  const suffix = arrival.after.slice(arrival.before.length);
  const graphemes = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(suffix), part => part.segment);
  // 长段落合并相邻字形，以免长录音生成数千个动画。
  const stride = Math.ceil(graphemes.length / 36);
  const runs: HTMLSpanElement[] = [];
  for (let start = 0; start < graphemes.length; start += stride) {
    const run = document.createElement("span");
    run.textContent = graphemes.slice(start, start + stride).join("");
    layer.append(run);
    if (run.textContent.trim()) runs.push(run);
  }
  if (!runs.length) return;

  const source = arrival.source;
  const animations: Animation[] = [];
  let stopMotion: (() => void) | undefined;
  const controller = new AbortController();
  const finish = () => {
    if (controller.signal.aborted) return;
    controller.abort();
    stopMotion?.();
    layer.remove();
    source?.frame.remove();
    for (const animation of animations) {
      animation.onfinish = animation.oncancel = null;
      animation.cancel();
    }
    animations.length = 0;
  };

  const height = input.offsetHeight;
  field.append(layer);
  layer.scrollTop = input.scrollTop;
  // 单字可能先于光带退场完成，长句则反过来，两者都完成后再还原原生输入框。
  let remaining = 1;
  const complete = () => { if (--remaining === 0) finish(); };
  if (source?.host.isConnected) {
    source.host.append(source.frame);
    stopMotion = playVoiceMotion(source.frame, source.motion, false);
    const leave = source.frame.animate([
      { opacity: 1, maskPosition: "100% 0", transform: "scaleY(1)", filter: "blur(0px)" },
      { opacity: 0.83, maskPosition: "56% 0", transform: "scaleY(.8)", filter: "blur(.35px)", offset: 0.4 },
      { opacity: 0, maskPosition: "0% 0", transform: "scaleY(.18)", filter: "blur(2px)" },
    ], { duration: timing.spatialFast.duration, fill: "both" });
    remaining++;
    leave.oncancel = finish;
    leave.onfinish = () => {
      stopMotion?.();
      stopMotion = undefined;
      source.frame.remove();
      complete();
    };
    animations.push(leave);
  }
  if (arrival.height > 0 && height > arrival.height) {
    animations.push(field.animate([
      { height: arrival.height + "px" }, { height: height + "px" },
    ], timing.effectsDefault));
  }
  const lead = source ? timing.effectsFast.duration * 0.7 : 0;
  const sweep = Math.min(timing.effectsSlow.duration * 2.7, graphemes.length * timing.effectsFast.duration * 0.24);
  runs.forEach((run, i) => {
    animations.push(run.animate([
      { opacity: 0, color: "var(--color-accent)", filter: "blur(3.5px)", maskPosition: "100% 0" },
      { opacity: 1, color: style.color, filter: "blur(0px)", maskPosition: "0% 0" },
    ], { ...timing.effectsSlow, fill: "both", delay: lead + sweep * i / runs.length }));
  });

  // 用户操作优先于播放，先露出真实的完整文本，再交给浏览器处理输入。
  const options = { capture: true, signal: controller.signal };
  for (const type of ["keydown", "pointerdown", "beforeinput", "compositionstart", "wheel", "blur", "resize"]) {
    window.addEventListener(type, finish, options);
  }
  input.addEventListener("scroll", finish, options);
  const width = input.clientWidth;
  const observer = new ResizeObserver(() => { if (input.clientWidth !== width) finish(); });
  observer.observe(input);
  controller.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
  window.matchMedia("(prefers-reduced-motion: reduce)").addEventListener("change", finish, options);
  const last = animations.at(-1)!;
  last.onfinish = complete;
  last.oncancel = finish;
  return finish;
}

/** 必须在 useComposerHeight 后调用，保证入场时可以读取本次草稿的最终行高。 */
export function useVoiceTranscript(input: RefObject<HTMLTextAreaElement | null>, value: string, owner: string, active = true) {
  const queued = useRef<Arrival | undefined>(undefined);
  useLayoutEffect(() => {
    const arrival = queued.current;
    queued.current = undefined;
    const node = input.current;
    if (!active || !node || !arrival || arrival.owner !== owner || node.value !== arrival.after) return;
    return reveal(node, arrival);
  }, [input, value, owner, active]);

  return (transcript: string) => {
    const node = input.current;
    if (active && node && motionAllowed(node)) {
      const before = node.value;
      let after = appendVoiceTranscript(before, transcript).replace(/\r\n?/g, "\n");
      if (node.maxLength >= 0) after = after.slice(0, node.maxLength);
      if (after.length > before.length) {
        queued.current = { owner, before, after, height: node.offsetHeight, source: captureVoiceMotion(node) };
      }
    }
    return (current: string) => appendVoiceTranscript(current, transcript);
  };
}
