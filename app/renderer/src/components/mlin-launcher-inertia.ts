export interface PointerSample { x: number; y: number; t: number }
export interface MlinRelease { dx: number; dy: number; durationMs: number }

const horizonMs = 64;
const maxGapMs = 90;
const stopMs = 48;
const jitterPx = 0.75;

const valid = (p: PointerSample) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.t);

/** Viewport pixels and monotonic milliseconds. Only the most recent direction contributes. */
export function planMlinRelease(samples: readonly PointerSample[], release: PointerSample): MlinRelease | null {
  if (!valid(release) || samples.length === 0) return null;
  const points: PointerSample[] = [];
  for (const p of [...samples, release]) {
    if (!valid(p)) return null;
    const last = points.at(-1);
    if (last && p.t < last.t) return null;
    if (last && p.t === last.t) points[points.length - 1] = p;
    else points.push(p);
  }

  // Equal-position move/up events do not reset the stopped-pointer clock.
  let anchor = points.length - 2;
  let beforeRelease = points[anchor];
  while (beforeRelease && Math.hypot(release.x - beforeRelease.x, release.y - beforeRelease.y) < jitterPx) {
    beforeRelease = points[--anchor];
  }
  const lastMotion = points[anchor + 1];
  if (!beforeRelease || !lastMotion) return null;
  const age = release.t - lastMotion.t;
  if (age >= stopMs) return null;
  const tx = release.x - beforeRelease.x, ty = release.y - beforeRelease.y;
  const tangentLength = Math.hypot(tx, ty);
  if (!Number.isFinite(tangentLength)) return null;
  const ux = tx / tangentLength, uy = ty / tangentLength;

  let dx = 0, dy = 0, span = 0;
  const cutoff = lastMotion.t - horizonMs;
  for (let i = anchor + 1; i > 0; i--) {
    const curr = points[i], prev = points[i - 1];
    if (!curr || !prev || curr.t <= cutoff) break;
    const dt = curr.t - prev.t, sx = curr.x - prev.x, sy = curr.y - prev.y;
    const length = Math.hypot(sx, sy);
    if (dt > maxGapMs || !Number.isFinite(length)) break;
    // Discard the earlier stroke after a reversal rather than flicking in the old direction.
    if (length >= jitterPx && sx * ux + sy * uy < -0.15 * length) break;
    const weight = Math.min(1, (curr.t - cutoff) / dt);
    dx += sx * weight; dy += sy * weight; span += dt * weight;
  }
  const length = Math.hypot(dx, dy);
  if (span < 6 || !Number.isFinite(length) || length < jitterPx) return null;
  const speed = (length / span) * (1 - age / stopMs);
  if (speed <= 0.075) return null;
  const strength = 1 - Math.exp(-(speed - 0.075) / 0.9);
  const durationMs = Math.round(96 + 54 * strength);
  // The cubic ease-out has initial slope 3, so travel = effective launch speed * duration / 3.
  const distance = (0.88 * strength * durationMs) / 3;
  if (distance < 1.25) return null;
  return { dx: (dx / length) * distance, dy: (dy / length) * distance, durationMs };
}

/** Unit-time cubic ease-out: no spring, overshoot, reversal or end-of-animation snap. */
export function mlinReleaseProgress(t: number): number {
  if (!Number.isFinite(t)) return t === Infinity ? 1 : 0;
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}