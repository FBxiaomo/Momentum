import { CAT_GESTURE_DURATION, type CatActivity, type CatGesture } from "./cat-state";

const { sin, cos, PI, abs } = Math;
const round = (value: number) => Math.round(value * 100) / 100;
const shift = (x: number, y: number) => `translate(${round(x)} ${round(y)})`;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const smooth = (value: number) => clamp(value) ** 2 * (3 - 2 * clamp(value));

export function createMaiPainter(svg: SVGSVGElement) {
  const nodes = new Map(Array.from(svg.querySelectorAll<SVGElement>("[data-mai]"), node => [node.dataset.mai, node]));
  const set = (name: string, key: string, value: string | number) => {
    const node = nodes.get(name)!;
    if (node.getAttribute(key) !== String(value)) node.setAttribute(key, String(value));
  };
  const fade = (name: string, amount: number) => set(name, "opacity", round(clamp(amount)));
  const move = (name: string, transform: string) => set(name, "transform", transform);
  const values = new Map<string, number>();
  return (mode: CatActivity | CatGesture, clock: number, age: number, elapsed: number,
    snap: boolean, still: boolean, look: [number, number]) => {
    const time = still ? 0 : clock;
    const follow = (key: string, goal: number, speed = 16) => {
      const before = values.get(key) ?? goal;
      const value = snap ? goal : goal + (before - goal) * Math.exp(-elapsed * speed);
      values.set(key, value);
      return value;
    };
    const progress = mode in CAT_GESTURE_DURATION ? clamp(age / CAT_GESTURE_DURATION[mode as CatGesture]) : 0;
    const phase = progress * PI * 2;
    const weight = still ? 1 : smooth(progress * 6) * smooth((1 - progress) * 5);
    const action = (name: CatGesture) => mode === name ? weight : 0;
    const thinking = mode === "thinking", speaking = mode === "replying";
    const done = mode === "done", listening = mode === "listening", error = mode === "error";
    const asleep = action("nap"), dance = action("dance"), joy = action("pet") + dance + Number(done);
    const peek = action("peek"), read = action("read"), wave = action("wave");
    const play = action("play"), typing = action("knead"), love = action("love"), wink = action("wink");
    const stretch = action("stretch"), stopped = Number(mode === "stopped");
    const idleScan = !still && mode === "idle" && abs(look[0]) + abs(look[1]) < .1
      ? smooth((time % 9 - 4) * 4) * smooth((5.6 - time % 9) * 3) * .56 : 0;
    const targetX = thinking ? -.66 + .3 * sin(age * 2.4) : read ? .82 * sin(phase * 3) :
      peek ? .87 * cos(phase) : look[0] + idleScan;
    const targetY = thinking ? -.7 : read || typing ? .6 : asleep ? .5 : look[1];
    const yaw = follow("yaw", targetX, 8), pitch = follow("pitch", targetY, 8);
    const turn = follow("turn", listening ? -10 : thinking ? 6 : error ? 6 * cos(age * 32) * Math.exp(-age * 3)
      : asleep * 9 + dance * 12 * sin(phase * 4) + wave * 9 * sin(phase * 3) - 8 * wink
        + action("pet") * 7 * sin(phase * 2) + peek * 11 * cos(phase), 19);
    const bounce = done ? -13 * sin(PI * clamp(age / .55)) : play ? -15 * abs(sin(phase * 2)) :
      dance ? -10 * abs(sin(phase * 4)) : typing ? 4 * sin(phase * 8) : 0;
    const height = follow("height", bounce + asleep * 7 + peek * 10 + stopped * 5 + (speaking ? 2 * sin(age * 8) : 0), 24);
    const squash = follow("squash", .08 * stretch - .075 * (asleep + peek) - .04 * action("pet") - bounce * .002);
    const scaleY = 1 + squash + .012 * sin(time * 2.5);
    move("body", shift(128 + yaw * 4, 128 + height - 2 * sin(time * 2.5)) +
      ` rotate(${round(turn + yaw * 3)}) scale(${round(1 - squash * .48 - yaw * yaw * .07)} ${round(scaleY - pitch * pitch * .04)}) translate(-128 -128)`);
    for (let index = 0; index < 5; index++) {
      const depth = (5 - index) / 5;
      move("side" + index, shift(-yaw * 14 * depth, (3 - pitch * 9) * depth));
    }
    move("face", shift(follow("fx", targetX * 15, 18), follow("fy", targetY * 9, 18)));
    const blink = still ? 0 : Math.max(0, 1 - abs(time % 5.7 - 2.15) / .105, 1 - abs(time % 8.3 - 5.8) / .11);
    const arc = follow("arc", joy + asleep + stopped);
    const heart = follow("heart", love), stars = follow("stars", play);
    const brow = follow("brow", Number(thinking || error || listening) + read + typing);
    for (const index of [0, 1]) {
      const side = index ? 1 : -1;
      const closed = Math.max(blink, index ? wink + wave * .7 : 0);
      const lift = (thinking || listening) ? side * 3 : 0;
      const size = follow("size" + index, error ? 1.32 : listening ? 1.13 : thinking ? 1 - side * .14 : 1 - typing * .22);
      move("eye" + index, shift(0, lift) + ` scale(${round(size)} ${round(size * (1 - .86 * closed))})`);
      fade("dot" + index, 1 - arc - heart - stars);
      fade("arc" + index, arc);
      set("arc" + index, "d", asleep || stopped ? "M-11 -2Q0 8 11 -2" : "M-11 3Q0 -13 11 3");
      fade("heart" + index, heart);
      fade("star" + index, stars);
      fade("brow" + index, brow);
      move("brow" + index, shift(0, -22 + lift) + ` rotate(${side * (error ? 20 : typing ? -24 : 9)})`);
      set("brow" + index, "d", "M-8 1Q0 -3 8 1");
    }
    fade("blush", follow("blush", .85 * (love + joy + wink)));
    const syllable = speaking ? sin(age * 10 + .7 * sin(age * 5)) : 0;
    const curve = follow("curve", error ? -7 : stopped ? 3 : thinking || read || typing ? 6 :
      speaking ? 11 + 6 * syllable : listening ? 9 : asleep ? 7 : joy || wink || love || play ? 16 : 12, 24);
    const half = follow("half", speaking ? 11 + 1.8 * syllable : joy || play ? 14 : asleep || thinking ? 9 : 11);
    const baseline = round(154 - curve / 2);
    set("mouth", "d", `M${round(134 - half)} ${baseline}Q134 ${round(baseline + curve)} ${round(134 + half)} ${baseline}`);
    const effect = (name: string, opacity: number, x: number, y: number, rotation = 0) => {
      const amount = follow(name + "Effect", opacity);
      fade(name, amount);
      if (amount > .005) move(name, shift(x, y) + ` rotate(${round(rotation)}) scale(${round(.55 + .45 * amount)})`);
    };
    effect("spark", Number(done) + dance + play + wink, 45, 47 + 4 * sin(time * 4), 12 * sin(time * 3));
    effect("tiny", Number(done) + dance + play, 25, 74 + 3 * cos(time * 4));
    effect("love", love + action("pet"), 222, 46 - 10 * progress, 12);
    effect("alert", Number(error), 42, 49, -14);
    effect("wave", wave + (speaking ? .68 + .3 * sin(age * 8) : 0), 239, 126);
    effect("sleep", asleep, 211, 54 + 3 * sin(time * 2));
  };
}
