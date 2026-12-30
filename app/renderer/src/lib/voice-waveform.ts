// 每个采样点保留的是电平，不保留音频。按时间插值，使不同刷新率下的传播速度一致。
const stepMs = 1000 / 60;
const historySize = 96;

export class VoiceEnvelope {
  private readonly samples = new Float32Array(historySize);
  private cursor = 0;
  private remainder = 0;
  private level = 0;

  advance(input: number, elapsed: number) {
    const target = Math.max(0, Math.min(1, input));
    const duration = Math.min(Math.max(0, elapsed), historySize * stepMs);
    const decay = target > this.level ? 22 : 64;
    const at = (ms: number) => target + (this.level - target) * Math.exp(-ms / decay);
    // 先计算跨过的采样点数，避免高刷新率下浮点余数在边界处丢帧。
    const total = this.remainder + duration;
    const steps = Math.floor(total / stepMs + 1e-9);
    for (let i = 1; i <= steps; i++) {
      this.cursor = (this.cursor + 1) % historySize;
      this.samples[this.cursor] = at(i * stepMs - this.remainder);
    }
    this.level = at(duration);
    this.remainder = Math.max(0, total - steps * stepMs);
  }

  at(ageMs: number): number {
    if (ageMs < this.remainder) {
      return this.level + (this.samples[this.cursor]! - this.level) * ageMs / this.remainder;
    }
    const offset = (ageMs - this.remainder) / stepMs;
    const steps = Math.floor(offset);
    if (steps >= historySize - 1) return 0;
    const index = (this.cursor - steps + historySize) % historySize;
    const recent = this.samples[index]!;
    const older = this.samples[(index + historySize - 1) % historySize]!;
    return recent + (older - recent) * (offset - steps);
  }
}

// 固定圆点的位置，只改变高度。新音节从中间向两端传开，两侧的时间跨度略有差异。
export function waveformPath(envelope: VoiceEnvelope, width: number, reduced: boolean,
  project?: (x: number, height: number, position: number) => { x: number; y: number; height: number }, drift = 0): string {
  const mini = width < 32;
  const half = mini ? 2 : Math.max(2, Math.min(88, Math.floor((width - 3) / 10)));
  const spacing = (width - 3) / (2 * half);
  const span = Math.min(1250, Math.max(320, half * 22));
  let path = "";
  for (let i = -half; i <= half; i++) {
    const distance = Math.abs(i) / half;
    const age = reduced ? 0 : Math.max(0, distance * span * (i < 0 ? 1 : 0.86) - drift);
    // 突出音节的起音。持续稳定的声音保持稳定，安静时没有合成波峰。
    const volume = envelope.at(age);
    const attack = reduced ? 0 : volume - envelope.at(age + 64);
    const strength = Math.min(1, Math.max(0, volume * 1.42 + attack * 0.5)) ** 1.22;
    const taper = mini ? 1 - distance * 0.48 : 1 - distance ** 2;
    let height = (mini ? 5.2 : 10.5) * strength * taper;
    let x = width / 2 + i * spacing;
    let y = 12;
    if (project) ({ x, y, height } = project(x, height, (i + half) / (2 * half)));
    path += `M${x.toFixed(2)} ${(y - height).toFixed(2)}V${(y + height).toFixed(2)}`;
  }
  return path;
}
