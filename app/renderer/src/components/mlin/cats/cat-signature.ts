import type { CatPose } from "./cat-pose";
import type { CatId } from "./cat-state";

const { sin, cos, PI } = Math;
const ease = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

// Times are seconds. A gesture lasts 3.8 s including the settle back to idle.
// The trajectory of each prop is authored in the same space as the paws.
export function signaturePose(id: CatId, t: number): Partial<CatPose> {
  const ramp = (a: number, b: number) => ease((t - a) / (b - a));
  const hold = (a: number, b: number, c: number, d: number) => ramp(a, b) * (1 - ramp(c, d));
  const f = hold(.04, .42, 3.12, 3.66);
  switch (id) {
    case "puff": {
      // Lick the left paw, then sweep it twice past the cheek and flick off the suds.
      const lick = hold(.15, .46, .8, 1.02);
      const wash = hold(.64, 1.08, 2.65, 3.15);
      const rub = (.5 + .5 * cos((t - 1.18) * 7.1)) * wash;
      const bubbles = ramp(.96, 2.95);
      return {
        lx: 11 * lick - 14 * wash - 6 * rub, ly: -31 * lick - 27 * wash - 18 * rub,
        lr: -28 * wash, rx: -4 * f, ry: -3 * f, tilt: -7 * lick - 11 * wash + 6 * rub,
        dx: -3 * lick - 5 * rub, dy: 3 * lick + 3 * rub, earL: 19 * rub, earR: 4 * wash,
        gx: -3 * lick, gy: 3 * lick, sleep: wash, talk: lick * (.56 + .44 * sin(t * 16)),
        tail: 11 * sin(t * 4) * f, prop: hold(1, 1.25, 2.52, 2.97),
        propX: 33 - 14 * bubbles, propY: 73 - 50 * bubbles, propAngle: -19 * sin(t * 4),
        happy: hold(2.86, 3.14, 3.35, 3.61), star2: hold(2.64, 2.95, 3.25, 3.55),
      };
    }
    case "ember": {
      // Follow a wind-up fish, crouch before the hop, then hug the catch.
      const ready = hold(.22, .57, .68, .9) + hold(1.08, 1.3, 1.37, 1.64);
      const jump = Math.max(0, 1 - ((t - .97) / .33) ** 2);
      const catchFish = hold(.55, .98, 1.2, 1.77);
      const hug = hold(1.05, 1.74, 2.94, 3.46);
      const nuzzle = sin((t - 1.7) * 6.4) * hug;
      return {
        bodyX: -9 * jump, bodyY: -13 * jump, squish: -.095 * ready, dx: -5 * catchFish,
        dy: 6 * ready + 3 * hug, tilt: -8 * catchFish + 7 * nuzzle, gx: -4 * f * (1 - hug), gy: 4 * f,
        lx: -31 * catchFish + 3 * hug, ly: 1 * catchFish - 10 * hug, rx: -13 * catchFish - 6 * hug,
        ry: -5 * catchFish - 3 * hug, tail: -16 * jump + 12 * sin(t * 9) * hug, earR: 12 * ready,
        size: .23 * catchFish, happy: hug, talk: .6 * hug, star: hold(1, 1.22, 1.4, 1.65),
        prop: hold(.1, .36, 2.94, 3.36), propX: 24 + 16 * catchFish + 60 * hug,
        propY: 125 - 16 * jump - 23 * hug - 2 * nuzzle, propAngle: -16 * jump + 9 * nuzzle,
      };
    }
    case "ink": {
      // Watch a falling star, scoop it back into the sky, then track its arc.
      const fall = ramp(.26, 1.48), toss = ramp(1.53, 2.33), drift = ramp(2.32, 3.23);
      const reach = hold(.79, 1.4, 1.78, 2.45);
      const push = hold(1.43, 1.79, 1.9, 2.39);
      const x = 21 + 15 * fall + 54 * toss ** 2 + 58 * drift;
      const y = 23 + 56 * fall - 58 * (2 * toss - toss * toss) + 11 * drift * drift;
      return {
        prop: hold(.1, .41, 2.98, 3.35), propX: x, propY: y, propAngle: 35 * fall + 310 * toss + 48 * drift,
        gx: (x - 84) * .075 * f, gy: (y - 65) * .085 * f, tilt: (-7 + 13 * drift) * f,
        dx: -4 * reach + 3 * drift * f, dy: 4 * reach - 4 * push, lx: -23 * reach - 5 * push,
        ly: -16 * reach - 19 * push, padL: reach, lr: -20 * reach, earR: 13 * reach,
        size: .17 * f, squish: -.044 * reach + .04 * push, tail: 13 * sin(t * 3.5) * f,
        star: hold(1.72, 1.9, 2.2, 2.52), star2: hold(2.74, 3.05, 3.25, 3.59),
        wink: hold(2.84, 3.01, 3.25, 3.43),
      };
    }
    case "miso": {
      // Rummage in the pocket, lift a flower and offer it with a little bow.
      const dig = hold(.07, .46, .97, 1.35);
      const lift = hold(.86, 1.61, 2.87, 3.5);
      const bow = hold(1.9, 2.24, 2.51, 2.95);
      const wiggle = dig * sin(15 * t), sway = sin((t - 1.62) * 4.1) * lift;
      return {
        gx: dig * 2 + lift * 3, gy: 4 * dig - lift, tilt: 9 * dig - 9 * lift + 4 * sway,
        dy: 5 * dig + 6 * bow, dx: 3 * dig - 4 * lift, charm: 13 * wiggle,
        rx: -16 * dig + 20 * lift + 2 * sway, ry: -5 * dig - 12 * lift + 4 * wiggle,
        lx: 8 * f, ly: -3 * f, earR: 9 * dig, tail: 14 * sin(t * 5.7) * lift,
        prop: hold(.93, 1.36, 2.92, 3.31), propX: 90 + 49 * lift + 5 * sway,
        propY: 104 - 32 * lift + 4 * bow, propAngle: 24 * lift + 8 * sway,
        happy: bow, talk: .68 * lift, heart: hold(1.93, 2.29, 2.95, 3.35), squish: -.047 * bow,
      };
    }
    case "cloud": {
      // Fold a note against the chest, give it a push, follow the paper plane.
      const fold = hold(.1, .51, .93, 1.38), launch = hold(.83, 1.48, 1.66, 2.32);
      const fly = ramp(1.15, 2.97), rise = ramp(1.15, 2.72);
      const flick = sin(12 * t) * fold;
      return {
        lx: 10 * fold, ly: -3 * fold - 4 * flick, rx: -12 * fold + 23 * launch, ry: -4 * fold - 23 * launch,
        rr: 28 * launch, dx: -3 * launch + 4 * fly * f, dy: 4 * fold - 4 * launch,
        tilt: 5 * fold - 8 * launch + 8 * fly * f, gy: 4 * fold - 4 * rise * f, gx: 4 * f * (1 - fold),
        earL: 13 * launch, size: .22 * f * (1 - fold), tail: -12 * launch + 8 * fly * f,
        prop: hold(.57, .96, 2.77, 3.1), propX: 84 + 48 * ramp(.87, 1.58) + 25 * fly,
        propY: 109 - 15 * ramp(.9, 1.45) - 73 * rise - 4 * sin(fly * 2 * PI), propAngle: 5 * flick - 19 * launch - 8 * sin(fly * 2 * PI),
        star: hold(1.39, 1.63, 2.22, 2.57), happy: hold(2.76, 3.01, 3.3, 3.57), talk: .48 * launch,
      };
    }
  }
}
