import { createContext, useContext, useLayoutEffect, useMemo, useRef } from "react";
import { CAT_ART } from "./art";
import { createCatAnimation, type CatAnimation } from "./cat-animation";
import dogs from "./art/dogs.json";
import { isDog, isBot, type CatActivity, type PetGesture, type PetId, type BotId } from "./cat-state";
import { SavedBotVisual } from "./BotVisual";
import { MAI_ART } from "./art/mai";

export const MlinIdentity = createContext<string | undefined>(undefined);
export const useMlinIdentity = () => useContext(MlinIdentity);

interface VisualProps {
  cat: PetId; activity?: CatActivity; gesture?: PetGesture; size: number | string; still?: boolean; paused?: boolean;
}
export function CatVisual(props: VisualProps) {
  return isBot(props.cat) ? <SavedBotVisual {...props} cat={props.cat} /> : <ZooVisual {...props} cat={props.cat} />;
}
function ZooVisual({ cat, activity = "idle", gesture, size, still = false, paused = false }: VisualProps & { cat: Exclude<PetId, BotId> }) {
  const visual = useRef<SVGSVGElement>(null);
  const animation = useRef<CatAnimation | undefined>(undefined);
  const art = useMemo(() => ({ __html: cat === "mai" ? MAI_ART : isDog(cat) ? dogs[cat] : CAT_ART[cat] }), [cat]);

  useLayoutEffect(() => {
    const svg = visual.current;
    if (!svg || still) return;
    const running = createCatAnimation(svg, cat);
    animation.current = running;
    return () => {
      running.destroy();
      animation.current = undefined;
    };
  }, [cat, still]);

  useLayoutEffect(() => {
    animation.current?.setPaused(paused);
  }, [cat, still, paused]);

  useLayoutEffect(() => {
    animation.current?.setPose(activity, gesture);
  }, [cat, still, activity, gesture]);

  // Only the SVG drawn by the bundled character rig reaches this element.
  return <svg key={cat + String(still)} ref={visual} className="mlin-cat-visual" aria-hidden="true" focusable="false"
    width={size} style={{ height: "auto", flex: "none", display: "block" }} viewBox={cat === "mai" ? "0 24 256 208" : isDog(cat) ? "0 15 200 162" : "0 0 180 146"}
    data-cat={cat} data-activity="idle" data-reduced={still || undefined} dangerouslySetInnerHTML={art} />;
}
