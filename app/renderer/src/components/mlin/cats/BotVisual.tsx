import { useLayoutEffect, useRef } from "react";
import type { BotDesign } from "@shared/mlin-bot";
import { createCatAnimation, type CatAnimation } from "./cat-animation";
import type { BotId, CatActivity, PetGesture } from "./cat-state";
import { useBots } from "./bot-store";

interface Props {
  cat: BotId; size: string | number; activity?: CatActivity; gesture?: PetGesture;
  still?: boolean; paused?: boolean;
}

export function SavedBotVisual(props: Props) {
  const bot = useBots().find(item => item.id === props.cat);
  return bot ? <BotVisual {...props} design={bot.design} /> : null;
}

export function BotVisual({ cat, design, size, still, paused, activity = "idle", gesture }: Props & { design: BotDesign }) {
  const ref = useRef<SVGSVGElement>(null);
  const animation = useRef<CatAnimation | undefined>(undefined);
  useLayoutEffect(() => {
    if (!ref.current || still) return;
    const player = createCatAnimation(ref.current, cat);
    animation.current = player;
    return () => { player.destroy(); animation.current = undefined; };
  }, [cat, design, still]);
  useLayoutEffect(() => { animation.current?.setPaused(!!paused); }, [cat, design, still, paused]);
  useLayoutEffect(() => { animation.current?.setPose(activity, gesture); }, [cat, design, still, activity, gesture]);
  const layer = (name: BotDesign["shapes"][number]["layer"]) =>
    design.shapes.map((shape, index) => shape.layer === name &&
      <path key={index} d={shape.d} fill={shape.fill} stroke={shape.stroke} strokeWidth={shape.width} />);
  return <svg key={String(!!still)} ref={ref} viewBox="0 0 200 162" width={size} className="mlin-cat-visual"
    style={{ height: "auto", display: "block", flex: "none" }} aria-hidden="true" focusable="false"
    data-cat={cat} data-motion={design.motion} data-eye={design.eyeY} data-reduced={still || undefined}
    strokeLinejoin="round" strokeLinecap="round">
    <g data-part="figure">
      <g data-part="back">{layer("back")}</g>
      {layer("body")}
      <g data-part="head">
        {layer("head")}{layer("detail")}
        <g transform={`translate(100 ${design.eyeY})`}>
          <g data-part="eyes" fill={design.ink}>
            {[-1, 1].map(side => <ellipse key={side} data-part={side === 1 ? "right" : "left"} cx={side * design.eyeGap} rx={design.eyeSize * .84} ry={design.eyeSize} />)}
          </g>
          <g transform="translate(0 21)" stroke={design.ink} strokeWidth="3.4">
            <path data-part="smile" d="M-8 -2 Q0 6 8 -2" fill="none" />
            <ellipse data-part="talk" rx="6" ry="5" fill={design.accent} opacity="0" />
          </g>
        </g>
        <g data-part="front">{layer("front")}</g>
      </g>
      <path data-part="heart" fill={design.accent} stroke={design.ink} strokeWidth="2.8" opacity="0"
        d="M163 38 C140 24 157 13 163 23 C173 11 185 26 163 38Z" />
      <path data-part="spark" fill={design.accent} stroke={design.ink} strokeWidth="2.5" opacity="0"
        d="M31 22 Q32 33 42 34 Q32 36 31 46 Q29 36 20 34 Q30 32 31 22Z" />
    </g>
  </svg>;
}
