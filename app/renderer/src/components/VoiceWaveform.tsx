import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { voiceMaxSeconds } from "@shared/voice-input";
import { usePrefersReducedMotion } from "../lib/use-prefers-reduced-motion";
import { playVoiceMotion } from "../lib/voice-motion";
import { VoiceEnvelope, waveformPath } from "../lib/voice-waveform";

interface Props {
  target?: RefObject<HTMLElement | null>;
  level: () => number;
  startedAt: number;
  stoppingAt?: number;
}

function Transcription() {
  const id = useId();
  return (
    <svg className="voice-transcription" width="100%" height="24" fill="none" stroke={`url(#${id})`} strokeLinecap="round" strokeLinejoin="round">
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x2="100%">
          <stop stopColor="var(--mom-brand-violet)" stopOpacity="0" />
          <stop offset="15%" stopColor="var(--mom-brand-violet)" stopOpacity=".78" />
          <stop className="voice-lead" offset="32%" stopColor="var(--mom-brand-violet)" />
          <stop className="voice-highlight" offset="52%" stopColor="var(--mom-brand-rose)" />
          <stop className="voice-trail" offset="72%" stopColor="var(--mom-brand-violet)" />
          <stop offset="85%" stopColor="var(--mom-brand-violet)" stopOpacity=".78" />
          <stop offset="100%" stopColor="var(--mom-brand-violet)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className="voice-veil" fill={`url(#${id})`} fillOpacity=".22" stroke="none" />
      <path className="voice-back" strokeWidth="1.25" opacity=".68" />
      <path className="voice-middle" strokeWidth=".95" opacity=".5" />
      <path className="voice-front" strokeWidth="1.85" />
    </svg>
  );
}

export function VoiceWaveform({ target, level, startedAt, stoppingAt }: Props) {
  const gradient = useId();
  const reduced = usePrefersReducedMotion();
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [envelope] = useState(() => new VoiceEnvelope());
  const surface = useRef<HTMLSpanElement>(null);
  const path = useRef<SVGPathElement>(null);
  const time = useRef<HTMLTimeElement>(null);

  // 有草稿时使用工具栏空隙，过窄时退回麦克风原位。只观察已有空间，波形不参与布局。
  useLayoutEffect(() => {
    const node = target?.current;
    if (!node) { setHost(null); return; }
    const place = () => setHost(node.clientWidth >= 56 ? node : null);
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    return () => observer.disconnect();
  }, [target]);

  useLayoutEffect(() => {
    if (!surface.current || stoppingAt === undefined) return;
    return playVoiceMotion(surface.current, { since: stoppingAt, envelope }, reduced);
  }, [stoppingAt, host, envelope, reduced]);

  useLayoutEffect(() => {
    const bars = path.current;
    const svg = bars?.ownerSVGElement;
    if (!svg || !bars || stoppingAt !== undefined) return;
    let width = 18;
    let previous = performance.now();
    let seconds = -1;
    let frame = 0;
    let previousPath = "";
    const resize = () => { width = Math.max(18, svg.clientWidth || 0); };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(svg);
    const draw = (now: number) => {
      const elapsed = Math.min(voiceMaxSeconds, Math.floor(Math.max(0, now - startedAt) / 1000));
      if (time.current && seconds !== elapsed) {
        seconds = elapsed;
        time.current.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      }
      envelope.advance(level(), now - previous);
      previous = now;
      const next = waveformPath(envelope, width, reduced);
      if (next !== previousPath) bars.setAttribute("d", next);
      previousPath = next;
    };
    draw(previous);
    // 减少动态效果时仅低频更新当前音量，不播放横向传播动画。
    const tick = (now: number) => { draw(now); frame = window.requestAnimationFrame(tick); };
    const interval = reduced ? window.setInterval(() => draw(performance.now()), 180) : undefined;
    if (!reduced) frame = window.requestAnimationFrame(tick);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.clearInterval(interval);
    };
  }, [host, level, reduced, startedAt, stoppingAt, envelope]);

  const wave = (
    <span ref={surface} className="voice-waveform" aria-hidden="true" data-phase={stoppingAt === undefined ? "recording" : "transcribing"}>
      <svg className="voice-live-wave" height="24" width="100%" fill="none">
        <defs>
          <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x2="100%">
            <stop stopColor="var(--mom-brand-violet)" stopOpacity=".28" />
            <stop offset="24%" stopColor="var(--mom-brand-violet)" />
            <stop offset="52%" stopColor="var(--mom-brand-rose)" />
            <stop offset="76%" stopColor="var(--mom-brand-violet)" />
            <stop offset="100%" stopColor="var(--mom-brand-violet)" stopOpacity=".28" />
          </linearGradient>
        </defs>
        <path ref={path} stroke={host ? `url(#${gradient})` : "currentColor"} strokeWidth={host ? 2.6 : 2.2} strokeLinecap="round" />
      </svg>
      {host && <time ref={time} />}
      {stoppingAt !== undefined && <Transcription />}
    </span>
  );
  return host ? createPortal(wave, host) : wave;
}
