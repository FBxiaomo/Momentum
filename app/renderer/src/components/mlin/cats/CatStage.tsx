import { useEffect, useRef, useState } from "react";
import { companionGesture, useActivityMotion } from "../../activity-motion";
import { catLook } from "./cat-gaze";
import { setCatLook } from "./cat-animation";
import { CatVisual, useMlinIdentity } from "./CatVisual";
import { catActivity } from "./cat-state";
import { PartnerDialog } from "./PartnerPicker";
import { appText, uiText, useUiLocale } from "../../../lib/i18n";
import { useStatusStore } from "../../../stores/status-store";
import { useSettingsStore } from "../../../stores/settings-store";
import { useCatId } from "../../../stores/mlin-launcher-layout";
import { toast } from "../../ui/Toast";
import { RoundedIcon } from "../../ui/RoundedIcon";
import "./cat-stage.css";
import "../../mlin-state.css";

const captions = ["listening", "thinking", "replying", "done", "error", "stopped", "stopping"] as const;

export function CatStage({ sid, busy, waiting, active, model, popout = false }: {sid: string; busy: boolean; waiting: boolean; active: boolean; model?: string; popout?: boolean}) {
  useUiLocale();
  const cat = useCatId();
  const assistantName = useMlinIdentity() || "Mlin";
  const motion = useActivityMotion(active ? sid : undefined, busy, waiting);
  const activity = useStatusStore(s => catActivity(s.bySession[sid]?.signals, busy, waiting));
  const stopping = useStatusStore(s => s.bySession[sid]?.signals.some(signal => signal.id === "stopping") ?? false);
  const caption = stopping && activity === "stopped" ? "stopping" : activity;
  const lite = useSettingsStore(s => s.performanceProfile.tier === "lite");
  const [choosing, setChoosing] = useState(false);
  const stage = useRef<HTMLElement>(null);
  const pet = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    // The overlay itself is click-through. Listen on the pane, never on the whole window.
    const area = stage.current?.closest<HTMLElement>(".chat-workspace") ?? stage.current, target = pet.current;
    if (!area || !target || !active || lite) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let bounds: DOMRect | undefined;
    const invalidate = () => { bounds = undefined; };
    const resize = new ResizeObserver(invalidate);
    resize.observe(area);
    resize.observe(target);
    let pointer: [number, number] | null = null;
    const aim = (x: number, y: number) => {
      const visual = target.querySelector("svg");
      if (visual) setCatLook(visual, x, y);
    };
    const clear = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      pointer = null;
      aim(0, 0);
    };
    const draw = () => {
      frame = 0;
      if (!pointer || preference.matches || document.hidden) { clear(); return; }
      bounds ??= target.getBoundingClientRect();
      const [x,y] = catLook(pointer[0],pointer[1],bounds);
      aim(x, y);
    };
    const look = (event: PointerEvent) => {
      if (event.pointerType === "touch" || preference.matches || document.hidden) return;
      // Far down the transcript, do not schedule frame work or hit-test the pet.
      if (bounds && (event.clientY > bounds.bottom + 2.7 * bounds.width ||
          event.clientX < bounds.left - 2.7 * bounds.width || event.clientX > bounds.right + 2.7 * bounds.width)) {
        if (pointer) clear();
        return;
      }
      pointer = [event.clientX, event.clientY];
      if (!frame) frame = requestAnimationFrame(draw);
    };
    area.addEventListener("pointermove", look, {passive:true});
    area.addEventListener("pointerleave", clear);
    area.addEventListener("pointercancel", clear);
    preference.addEventListener("change", clear);
    document.addEventListener("visibilitychange", clear);
    window.addEventListener("blur", clear);
    return () => {
      clear();
      resize.disconnect();
      area.removeEventListener("pointermove", look);
      area.removeEventListener("pointerleave", clear);
      area.removeEventListener("pointercancel", clear);
      preference.removeEventListener("change", clear);
      document.removeEventListener("visibilitychange", clear);
      window.removeEventListener("blur", clear);
    };
  }, [active, cat, lite]);
  useEffect(() => { if (!active) setChoosing(false); }, [active]);
  const chooseLabel = uiText("mlin.cat.choose");
  return <section ref={stage} className="mlin-cat-stage" data-activity={activity} aria-label={uiText("mlin.cat.companion")}>
    <div className="mlin-cat-stage-inner">
      <button ref={pet} type="button" className="mlin-cat-stage-pet" onClick={() => setChoosing(true)} aria-haspopup="dialog"
        title={chooseLabel} aria-label={chooseLabel}>
        <CatVisual cat={cat} activity={activity} gesture={companionGesture(cat, motion)} size="100%" paused={!active} />
      </button>
      <div className="mlin-cat-stage-copy">
        <button type="button" className="mlin-cat-nameplate" title={chooseLabel} aria-haspopup="dialog" onClick={() => setChoosing(true)}>{assistantName}</button>
        <span className="mlin-cat-stage-caption" aria-live="polite" aria-atomic="true">
          <span className="sr-only">{uiText("mlin.cat.state." + caption)}</span>
          {captions.map(state => <span key={state} aria-hidden="true" data-current={state === caption}>
            {uiText("mlin.cat.state." + state)}
          </span>)}
        </span>
      </div>
    </div>
    {popout && <div className="mlin-cat-stage-tools">
      <button type="button" className="mlin-stage-tool" title={uiText("activity.mlin")} aria-label={uiText("activity.mlin")}
        onClick={() => { void window.electronAPI.window.openMlin(true).catch(() => toast(uiText("mlin.managed.openError"))); }}>
        <RoundedIcon name="activity" size={17} />
      </button>
      <button type="button" className="mlin-stage-tool mlin-stage-popout" title={uiText("ui.Mlin.openStandalone")} aria-label={uiText("ui.Mlin.openStandalone")}
        onClick={() => { void window.electronAPI?.window.openMlin().catch((e: unknown) => toast(appText(e instanceof Error ? e.message : String(e)))); }}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="5" width="17" height="14" rx="2.3"/><path d="M4 9h16"/><circle cx="15.3" cy="7.1" r=".45"/><circle cx="17.6" cy="7.1" r=".45"/>
        </svg>
      </button>
    </div>}
    {active && <PartnerDialog open={choosing} onClose={() => setChoosing(false)} title={chooseLabel} model={model} />}
  </section>;
}
