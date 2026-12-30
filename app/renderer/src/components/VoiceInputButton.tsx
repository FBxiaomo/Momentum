import { RoundedIcon } from "./ui/RoundedIcon";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { voiceMaxSeconds } from "@shared/voice-input";
import { uiText, useUiLocale } from "../lib/i18n";
import { startVoiceCapture, type VoiceCapture } from "../lib/voice-capture";
import { hasOpenModal } from "./ui/Modal";
import { Tooltip } from "./ui/Tooltip";
import { toastError } from "./ui/Toast";
import { useVoiceInputConfigured } from "./settings/VoiceInputSettings";
import { VoiceWaveform } from "./VoiceWaveform";

type VoicePhase = "idle" | "permission" | "recording" | "transcribing";
// 为 Ctrl+Alt+其他键留出时间，不在短按修饰键时打开麦克风。
const holdDelayMs = 180;

interface Recording {
  id: string;
  source: "hold" | "button";
  controller: AbortController;
  capture?: VoiceCapture;
  startedAt?: number;
  stoppingAt?: number;
  transcribing?: boolean;
}

function shortcutBlocked() {
  return document.hidden || hasOpenModal() || !!document.querySelector(".settings-overlay-v3.open, .composer-popover");
}

function inComposer(trigger: HTMLButtonElement, target: EventTarget | null) {
  if (trigger.closest('[inert], [hidden], [aria-hidden="true"]')) return false;
  if (!(target instanceof Element) || target === document.body) return true;
  return trigger.contains(target) ||
    (target.matches("textarea.chat-input:not(:disabled):not([readonly])") && trigger.closest(".input-card")?.contains(target));
}

interface VoiceInputProps {
  active: boolean;
  owner: string;
  waveformTarget?: RefObject<HTMLElement | null>;
  onBusyChange?: (busy: boolean) => void;
  onText: (text: string) => void;
}

export function VoiceInputButton({ active, owner, waveformTarget, onBusyChange, onText }: VoiceInputProps): JSX.Element | null {
  useUiLocale();
  const api = window.electronAPI?.voiceInput;
  const configured = useVoiceInputConfigured();
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [error, setError] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const statusId = useId();
  const pending = useRef<Recording | undefined>(undefined);

  const abort = useCallback(() => {
    const recording = pending.current;
    pending.current = undefined;
    if (!recording) return;
    recording.controller.abort();
    if (recording.transcribing) void api?.cancel(recording.id).catch(() => {});
  }, [api]);
  const cancel = useCallback(() => { abort(); setPhase("idle"); }, [abort]);

  useLayoutEffect(() => { onBusyChange?.(phase !== "idle"); }, [onBusyChange, phase]);
  useLayoutEffect(() => {
    setPhase("idle");
    setError(undefined);
    return abort;
  }, [active, owner, abort]);
  useLayoutEffect(() => { if (!configured) cancel(); }, [configured, cancel]);
  useEffect(() => {
    if (!error) return;
    toastError(uiText(error));
    const timer = window.setTimeout(() => setError(undefined), 6000);
    return () => window.clearTimeout(timer);
  }, [error]);

  async function finish(recording: Recording) {
    if (!api || pending.current !== recording || !recording.capture || recording.stoppingAt !== undefined) return;
    recording.stoppingAt = performance.now();
    setPhase("transcribing");
    try {
      const wav = await recording.capture.stop();
      if (pending.current !== recording) return;
      if (!wav) { setError("voiceInput.empty"); return; }
      recording.transcribing = true;
      const result = await api.transcribe(recording.id, wav);
      if (pending.current !== recording) return;
      if (result.ok && result.text) actions.current.onText(result.text);
      else if (result.ok) setError("voiceInput.empty");
      else if (result.reason !== "cancelled") setError(`voiceInput.error.${result.reason}`);
    } catch {
      if (pending.current === recording) setError("voiceInput.error.unavailable");
    } finally {
      if (pending.current === recording) { pending.current = undefined; setPhase("idle"); }
    }
  }

  async function startRecording(source: Recording["source"]) {
    if (!api || !active || pending.current) return;
    if (!configured) { setError("voiceInput.error.unconfigured"); return; }
    if (!navigator.mediaDevices?.getUserMedia) { setError("voiceInput.error.noDevice"); return; }
    setError(undefined);
    const recording: Recording = { id: crypto.randomUUID(), source, controller: new AbortController() };
    pending.current = recording;
    setPhase("permission");
    try {
      const capture = await startVoiceCapture(recording.controller.signal, () => void finish(recording), () => {
        if (pending.current === recording) { cancel(); setError("voiceInput.error.noDevice"); }
      });
      if (pending.current !== recording) return;
      recording.capture = capture;
      recording.startedAt = performance.now();
      setPhase("recording");
    } catch (error) {
      if (pending.current !== recording) return;
      cancel();
      const name = error instanceof Error ? error.name : "";
      setError(name === "NotAllowedError" || name === "SecurityError" ? "voiceInput.error.permission"
        : name === "NotFoundError" || name === "NotReadableError" ? "voiceInput.error.noDevice" : "voiceInput.error.capture");
    }
  }

  function toggle() {
    const existing = pending.current;
    if (!existing) void startRecording("button");
    else if (existing.capture && existing.stoppingAt === undefined) void finish(existing);
    else cancel();
  }

  const actions = useRef({ startRecording, finish, onText });
  useLayoutEffect(() => { actions.current = { startRecording, finish, onText }; });
  useLayoutEffect(() => {
    const button = trigger.current;
    if (!api || !active || !button) return;
    let timer: number | undefined;
    const disarm = () => {
      if (timer === undefined) return;
      window.clearTimeout(timer);
      timer = undefined;
    };
    const interrupt = () => {
      disarm();
      const recording = pending.current;
      if (recording?.source === "hold" && recording.stoppingAt === undefined) cancel();
    };
    const keyDown = (event: KeyboardEvent) => {
      const modifier = event.key === "Control" || event.key === "Alt";
      if (!modifier && timer === undefined && !pending.current) return;
      const composing = event.isComposing || event.keyCode === 229;
      if (event.key === "Escape" && (timer !== undefined || pending.current) && !composing && !event.defaultPrevented && !shortcutBlocked()) {
        event.preventDefault();
        event.stopPropagation();
        disarm();
        cancel();
        return;
      }
      // 第三个按键属于其他快捷键，不吞掉该按键，也不上传已经录到的片段。
      if (!modifier || composing || event.metaKey || event.shiftKey || event.getModifierState("AltGraph")) {
        interrupt();
        return;
      }
      if (event.repeat || event.defaultPrevented || !event.ctrlKey || !event.altKey || timer !== undefined || pending.current) return;
      if (shortcutBlocked() || !inComposer(button, event.target) || !inComposer(button, document.activeElement)) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (event.defaultPrevented || shortcutBlocked() || !inComposer(button, document.activeElement)) return;
        void actions.current.startRecording("hold");
      }, holdDelayMs);
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key !== "Control" && event.key !== "Alt") return;
      disarm();
      const recording = pending.current;
      if (recording?.source !== "hold" || recording.stoppingAt !== undefined) return;
      // 授权界面还没返回时松键必须作废本次请求，不能在松开后开始采集。
      if (!recording.capture || shortcutBlocked() || !inComposer(button, document.activeElement)) cancel();
      else void actions.current.finish(recording);
    };
    const blur = () => { disarm(); cancel(); };
    const visibility = () => { if (document.hidden) blur(); };
    const focusChanged = (event: FocusEvent) => {
      if (timer === undefined && pending.current?.source !== "hold") return;
      const next = event.type === "focusin" ? event.target : event.relatedTarget;
      if (!next || !inComposer(button, next)) interrupt();
    };
    window.addEventListener("keydown", keyDown, true);
    window.addEventListener("keyup", keyUp, true);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
    document.addEventListener("focusin", focusChanged);
    document.addEventListener("focusout", focusChanged);
    document.addEventListener("compositionstart", interrupt, true);
    return () => {
      disarm();
      window.removeEventListener("keydown", keyDown, true);
      window.removeEventListener("keyup", keyUp, true);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", visibility);
      document.removeEventListener("focusin", focusChanged);
      document.removeEventListener("focusout", focusChanged);
      document.removeEventListener("compositionstart", interrupt, true);
    };
  }, [active, api, cancel, owner]);

  useEffect(() => {
    const recording = pending.current;
    if (phase !== "recording" || !recording?.capture) return;
    const timer = window.setTimeout(() => void actions.current.finish(recording), voiceMaxSeconds * 1000);
    return () => window.clearTimeout(timer);
  }, [phase]);

  const status = phase === "idle" ? "" : `${uiText(`voiceInput.${phase}`)} · Esc ${uiText("common.cancel")}`;
  if (!api) return null;
  const label = phase === "idle" ? uiText("voiceInput.title") : phase === "recording" ? uiText("voiceInput.stop") : uiText("common.cancel");
  const busy = phase === "permission" || phase === "transcribing";
  const recording = phase === "recording" || phase === "transcribing" ? pending.current : undefined;
  return (
    <Tooltip className="shrink-0" tip={error ? uiText(error) : phase === "idle" ? uiText("voiceInput.holdToRecord") : busy ? `Esc ${label}` : label}>
      <button ref={trigger} type="button" className="inp-icon-btn voice-input-trigger" disabled={!active}
        data-phase={phase} data-error={!!error} aria-label={label} aria-busy={busy}
        aria-describedby={status ? statusId : undefined} aria-keyshortcuts="Control+Alt"
        onKeyDown={event => {
          if ((event.key === "Enter" || event.key === " ") && (event.repeat || (event.ctrlKey && event.altKey))) event.preventDefault();
        }} onClick={toggle}>
        {recording?.capture && recording.startedAt !== undefined &&
          <VoiceWaveform target={waveformTarget} level={recording.capture.level} startedAt={recording.startedAt} stoppingAt={recording.stoppingAt} />}
        <span className="voice-symbol" aria-hidden="true" data-icon={phase === "idle" ? "microphone" : phase === "recording" ? "stop" : "cancel"}>
          <RoundedIcon name="microphone" size={17} />
          <RoundedIcon name="stop" size={17} />
          {phase === "permission" ? <svg data-icon="cancel" className="voice-input-progress" width="18" height="18" viewBox="0 0 18 18"
            fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
            <circle cx="9" cy="9" r="7.25" opacity=".2" />
            <circle className="origin-center motion-safe:animate-spin" cx="9" cy="9" r="7.25" strokeDasharray="16 30" />
            <path d="m7 7 4 4m0-4-4 4" />
          </svg> : <RoundedIcon name="cancel" size={18} />}
        </span>
      </button>
      {status && <span className="sr-only" role="status" id={statusId}>{status}</span>}
    </Tooltip>
  );
}
