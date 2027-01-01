import { makeKitten } from "./art/kitten";
import { CAT_POSE_FIELDS, computeCatPose, neutralCatPose, type CatPose } from "./cat-pose";
import { createDogPainter } from "./dog-motion";
import { isBot } from "./cat-state";
import { createBotPainter } from "./bot-motion";
import { createMaiPainter } from "./mai-motion";
import { gestureDuration, isDog, CAT_IDS, type CatActivity, type CatGesture, type PetGesture, type PetId } from "./cat-state";

const SYNC_PREFERENCE = "(prefers-reduced-motion: reduce)";
const STATIC_POSE_TIME: Partial<Record<CatActivity | CatGesture, number>> = {
  signature: 1.68, nap: 2, play: .93, done: .44, wave: .58, read: .37, dance: .46, peek: .32, stretch: 1.1,
};
const RESPONSE_SPEED: Partial<CatPose> = {
  flip: 67, blink: 96, tail: 12, charm: 15, talk: 45, earL: 28, earR: 28, tilt: 17, gx: 32, gy: 32,
};
const activeAnimations = new WeakMap<SVGSVGElement, CatAnimation>();

export interface CatAnimation {
  setPose(activity: CatActivity, gesture?: PetGesture): void;
  setPaused(paused: boolean): void;
  setLook(x: number, y: number): void;
  destroy(): void;
}

/** Update the nearby gaze target in the same SVG units used by catLook. */
export function setCatLook(svg: SVGSVGElement, x: number, y: number) {
  activeAnimations.get(svg)?.setLook(x, y);
}

export function createCatAnimation(svg: SVGSVGElement, cat: PetId): CatAnimation {
  const doc = svg.ownerDocument;
  const win = doc.defaultView ?? window;
  const preference = win.matchMedia(SYNC_PREFERENCE);
  const dog = isDog(cat) ? createDogPainter(svg, cat) : undefined;
  const bot = cat === "mai" ? createMaiPainter(svg) : isBot(cat) ? createBotPainter(svg) : undefined;
  const index = isDog(cat) || isBot(cat) || cat === "mai" ? -1 : CAT_IDS.indexOf(cat);
  const draw = index === -1 ? undefined : makeKitten(index, svg);
  const pose = neutralCatPose();
  const velocity = neutralCatPose();
  let clock = 0;
  let age = 0;
  let lastTime = 0;
  let frame: number | undefined;
  let activity: CatActivity = "idle";
  let gesture: PetGesture | undefined;
  let paused = false;
  const reducedMotion = () => preference.matches || doc.documentElement.dataset.perfTier === "lite";
  let reduced = reducedMotion();
  let look: [number, number] = [0, 0];

  function paint(elapsed: number, snap: boolean) {
    if (dog) {
      dog(gesture ?? activity, clock, age, elapsed, snap, reduced, look);
      return;
    }
    const mode = (gesture as CatGesture | undefined) ?? activity;
    const poseAge = reduced ? (mode === "idle" ? 0 : STATIC_POSE_TIME[mode] ?? .68) : age;
    if (bot) {
      bot(mode, clock, poseAge, elapsed, snap, reduced, look);
      return;
    }
    const target = computeCatPose(index, reduced ? 0 : clock, poseAge, mode, reduced, look);
    for (const field of CAT_POSE_FIELDS) {
      // Fade an interrupted prop in place. A newly visible one starts at
      // its own anchor instead of travelling across the face from (0, 0).
      const opacity = field === "propX" || field === "propY" || field === "propAngle" ? pose.prop
        : field === "ballX" || field === "ballY" ? pose.ball : undefined;
      if (opacity !== undefined && target[field] === undefined) continue;
      const goal = target[field] ?? 0;
      if (snap || (opacity !== undefined && opacity < .04)) {
        pose[field] = goal;
        velocity[field] = 0;
        continue;
      }
      // Keep position and velocity when a new activity interrupts the current pose.
      const speed = RESPONSE_SPEED[field] ?? 24;
      const offset = pose[field] - goal;
      const momentum = velocity[field] + speed * offset;
      const decay = Math.exp(-speed * elapsed);
      pose[field] = goal + (offset + elapsed * momentum) * decay;
      velocity[field] = (velocity[field] - speed * elapsed * momentum) * decay;
    }
    draw?.(pose, poseAge, mode);
  }

  function tick(now: number) {
    frame = undefined;
    if (!svg.isConnected || paused || doc.hidden || reduced) return;
    const elapsed = Math.max(0, Math.min(.068, (now - lastTime) / 1000));
    lastTime = now;
    clock += elapsed;
    age += elapsed;
    if (gesture && age >= gestureDuration(cat, gesture)) {
      gesture = undefined;
      age = 0;
      delete svg.dataset.gesture;
    }
    paint(elapsed, false);
    frame = win.requestAnimationFrame(tick);
  }

  function stopFrame() {
    if (frame !== undefined) win.cancelAnimationFrame(frame);
    frame = undefined;
  }

  function syncPlayback() {
    stopFrame();
    reduced = reducedMotion();
    svg.dataset.paused = String(paused || doc.hidden);
    svg.dataset.reduced = String(reduced);
    if (reduced) {
      look = [0, 0];
      paint(0, true);
    } else if (!paused && !doc.hidden) {
      lastTime = win.performance.now();
      frame = win.requestAnimationFrame(tick);
    }
  }

  const animation: CatAnimation = {
    setPose(nextActivity, nextGesture) {
      if (nextActivity === activity && !nextGesture && !gesture) return;
      activity = nextActivity;
      gesture = nextGesture;
      age = 0;
      svg.dataset.activity = activity;
      if (gesture) svg.dataset.gesture = gesture;
      else delete svg.dataset.gesture;
      if (paused || doc.hidden || reduced) paint(0, true);
    },
    setPaused(nextPaused) {
      paused = nextPaused;
      syncPlayback();
    },
    setLook(x, y) {
      look = [x / 2.3, y / 1.6];
    },
    destroy() {
      stopFrame();
      tierObserver.disconnect();
      doc.removeEventListener("visibilitychange", syncPlayback);
      preference.removeEventListener("change", syncPlayback);
      activeAnimations.delete(svg);
    },
  };
  const tierObserver = new MutationObserver(syncPlayback);
  tierObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-perf-tier"] });
  activeAnimations.set(svg, animation);
  svg.dataset.activity = activity;
  paint(0, true);
  doc.addEventListener("visibilitychange", syncPlayback);
  preference.addEventListener("change", syncPlayback);
  syncPlayback();
  return animation;
}
