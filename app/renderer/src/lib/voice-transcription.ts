import { waveformPath, type VoiceEnvelope } from "./voice-waveform";

const tau = Math.PI * 2;

function smoothStep(value: number, start: number, end: number) {
  const p = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return p * p * (3 - 2 * p);
}

// 三根线共用缓慢移动的起伏中心，通过相位差展开和交织，首尾始终收在同一条基线上。
function strand(u: number, seconds: number, cycles: number, amplitude: number, depth: number) {
  const envelope = Math.sin(Math.PI * u) ** 1.35;
  const drift = seconds * 2.42;
  const swell = Math.sin(tau * u - seconds * 1.24);
  const phase = tau * cycles * u - drift + 0.65 * swell;
  const spread = 1.55 + Math.sin(tau * u + seconds * 1.35) * 0.72;
  const lift = Math.sin(phase - depth * spread) * (0.74 + 0.2 * Math.cos(phase * 0.43 + depth));
  const bend = 0.15 * Math.sin(phase * 1.8 + seconds * 0.82 + depth);
  return 12 + envelope * amplitude * (lift + bend);
}

export interface VoiceMotion {
  readonly envelope: VoiceEnvelope;
  readonly since: number;
}

export function transcriptionPaths(width: number, liveWidth: number, elapsed: number, reduced: boolean, envelope: VoiceEnvelope) {
  const t = reduced ? 0 : elapsed / 1000;
  const mini = width < 36;
  const cycles = mini ? 0.95 : Math.min(3.4, 1.25 + width / 300);
  const amplitude = mini ? 6.8 : 10.1;
  const travel = reduced ? 1 : smoothStep(elapsed, 0, 540);
  const ink = reduced ? 1 : smoothStep(elapsed, 80, 470);
  const dissolve = reduced ? 1 : smoothStep(elapsed, 190, 620);
  // 松键后不再采集。原有音节依惯性向外滑动，竖条逐根变短并落到流线所在的位置。
  const live = dissolve === 1 ? "" : waveformPath(envelope, liveWidth, false, (x, height, u) => {
    const settle = smoothStep(elapsed, 105 * Math.abs(2 * u - 1), 500);
    const axis = strand(u, t, cycles, amplitude, 0);
    return {
      x: x + (width - liveWidth) * u * travel,
      y: 12 + (axis - 12) * settle,
      height: height * (1 - settle),
    };
  }, 96 * (1 - Math.exp(-elapsed / 96)));

  const samples = Math.min(112, Math.max(18, Math.ceil(width / 5)));
  const trace = (depth: number) => {
    const points: string[] = [];
    for (let i = 0; i <= samples; i++) {
      const u = i / samples;
      const x = 1 + u * (width - 2);
      const y = 12 + (strand(u, t, cycles, amplitude, depth) - 12) * travel;
      points.push(`${x.toFixed(2)} ${y.toFixed(2)}`);
    }
    return points;
  };
  const front = trace(0);
  const back = trace(1);
  const line = (points: string[]) => "M" + points.join("L");
  return {
    live, ink, dissolve,
    highlight: 0.5 + 0.117 * Math.sin(1.52 * t) + 0.029 * Math.sin(2.24 * t),
    front: line(front),
    middle: line(trace(0.48)),
    back: line(back),
    veil: line(front) + "L" + back.reverse().join("L") + "Z",
  };
}
