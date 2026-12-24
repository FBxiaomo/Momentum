import type { CSSProperties } from "react";
import type { AmbientParticleKind } from "../types";

interface ParticleSpec {
  left: string;
  delay: string;
  dur: string;
  size: number;
  drift: string;
}

/** 避开伙伴中央脸部区域，只在左右两侧错峰缓落（最多 8 个） */
const PARTICLE_SLOTS: readonly ParticleSpec[] = [
  { left: "6%", delay: "0s", dur: "6.4s", size: 4, drift: "6px" },
  { left: "20%", delay: "1.9s", dur: "7.2s", size: 3.5, drift: "-5px" },
  { left: "80%", delay: "0.8s", dur: "6.8s", size: 4, drift: "-6px" },
  { left: "92%", delay: "2.7s", dur: "7.5s", size: 3.2, drift: "5px" },
  { left: "13%", delay: "3.6s", dur: "7.0s", size: 3.8, drift: "4px" },
  { left: "86%", delay: "4.4s", dur: "6.6s", size: 3.6, drift: "-4px" },
  { left: "2%", delay: "5.1s", dur: "7.8s", size: 3.2, drift: "7px" },
  { left: "96%", delay: "5.8s", dur: "7.1s", size: 3.4, drift: "-7px" },
];

const PARTICLE_COLOR: Record<Exclude<AmbientParticleKind, "none">, string> = {
  snow: "#faf8f2",
  petal: "#e8a5ad",
  leaf: "#d98b4e",
  rain: "#8ec0dc",
  firefly: "#f6df7d",
  sparkle: "#efc05f",
  confetti: "#c85a53",
  osmanthus: "#f0c46c",
  dew: "#9cc5dc",
  steam: "#e8e3da",
  heart: "#d97a82",
  star: "#f0c46c",
  bubble: "#b8dce8",
  ember: "#e39155",
};

export function AmbientParticles({
  kind,
  count,
  reduced,
}: {
  kind: AmbientParticleKind;
  count: number;
  reduced: boolean;
}): JSX.Element | null {
  if (kind === "none" || count <= 0 || reduced) return null;
  const clamped = Math.min(8, Math.max(0, count));
  const color = PARTICLE_COLOR[kind];

  return (
    <div className="sm-particles" data-kind={kind} aria-hidden="true">
      {PARTICLE_SLOTS.slice(0, clamped).map((slot, index) => {
        const style = {
          left: slot.left,
          width: `${slot.size}px`,
          height: kind === "rain" ? `${slot.size * 2.4}px` : `${slot.size}px`,
          background:
            kind === "confetti"
              ? ["#c85a53", "#efc05f", "#6fa36a", "#8ec0dc"][index % 4]
              : color,
          animationDelay: slot.delay,
          animationDuration: slot.dur,
          "--sm-drift": slot.drift,
        } as CSSProperties;
        return <span key={index} className={`sm-particle sm-particle-${kind}`} style={style} />;
      })}
    </div>
  );
}
