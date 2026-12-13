import { CAT_GESTURE_DURATION, type CatActivity, type CatGesture } from "./cat-state";

export function createBotPainter(svg: SVGSVGElement) {
  const parts = new Map(Array.from(svg.querySelectorAll<SVGElement>("[data-part]"), node => [node.dataset.part, node]));
  const set = (part: string, key: string, value: string) => {
    const element = parts.get(part);
    if (element && element.getAttribute(key) !== value) element.setAttribute(key, value);
  };
  const speed = svg.dataset.motion === "calm" ? .7 : svg.dataset.motion === "bouncy" ? 1.45 : 1;
  const eyeY = Number(svg.dataset.eye);
  let gazeX = 0, gazeY = 0, angle = 0, lift = 0;
  return (mode: CatActivity | CatGesture, clock: number, age: number, elapsed: number,
    snap: boolean, still: boolean, look: [number, number]) => {
    const progress = mode in CAT_GESTURE_DURATION ? Math.min(1, age / CAT_GESTURE_DURATION[mode as CatGesture]) : 0;
    const phase = progress * 2 * Math.PI;
    const pulse = Math.sin(progress * Math.PI);
    const time = still ? 0 : clock * speed;
    const smooth = snap ? 1 : 1 - Math.exp(-elapsed * 16);
    gazeX += (look[0] * 4 - gazeX) * smooth;
    gazeY += (look[1] * 3 - gazeY) * smooth;
    const sleeping = mode === "nap" || mode === "stopped";
    const tilt = mode === "thinking" ? -9 + 3 * Math.sin(age * 2) : mode === "listening" ? 9 :
      mode === "dance" ? 14 * Math.sin(phase * 4) : mode === "pet" ? 10 * Math.sin(phase * 2) :
      mode === "wave" ? 11 * Math.sin(phase * 3) : mode === "read" ? -6 * pulse :
      mode === "error" ? 7 * Math.sin(20 * age) * Math.exp(-age * 2) : sleeping ? 8 : 0;
    const jump = mode === "done" ? -8 * Math.sin(Math.min(1, age / .7) * Math.PI) :
      mode === "play" ? -12 * Math.abs(Math.sin(phase * 2)) : mode === "peek" ? 15 * pulse :
      mode === "knead" ? 5 * Math.sin(phase * 5) : mode === "dance" ? -7 * Math.abs(Math.sin(phase * 3)) :
      mode === "stretch" ? -6 * pulse : sleeping ? 5 : 0;
    angle += (tilt + gazeX * .9 + Math.sin(time * 1.5) * 1.8 - angle) * smooth;
    lift += (jump - 2 * Math.sin(time * 2.4) - lift) * smooth;
    const blink = sleeping ? .13 : 1 - .92 * Math.max(0, 1 - Math.abs(time % 4.7 - 3.8) / .11);
    const talking = mode === "replying" || mode === "error" || mode === "play";
    const scale = 1 + (mode === "stretch" ? .06 * pulse : .012 * Math.sin(time * 2.4));
    set("figure", "transform", `translate(100 ${145+lift}) scale(1 ${scale}) translate(-100 -145)`);
    set("head", "transform", `rotate(${angle} 100 ${eyeY+12})`);
    set("back", "transform", `rotate(${Math.sin(time * 3) * 4} 100 110)`);
    set("front", "transform", `rotate(${-angle * .08} 100 ${eyeY})`);
    set("eyes", "transform", `translate(${gazeX + (mode === "read" ? 5 * Math.sin(phase * 3) : 0)} ${gazeY}) scale(1 ${blink})`);
    set("right", "transform", `scale(1 ${mode === "wink" ? 1 - .92 * pulse : 1})`);
    set("smile", "opacity", talking ? "0" : "1");
    set("talk", "opacity", talking ? "1" : "0");
    set("talk", "transform", `scale(1 ${mode === "replying" ? .4 + .7 * Math.abs(Math.sin(age * 9)) : 1})`);
    set("heart", "opacity", mode === "love" || mode === "pet" ? String(pulse) : "0");
    set("heart", "transform", `translate(0 ${-12 * progress})`);
    set("spark", "opacity", mode === "done" ? "1" : mode === "dance" || mode === "wave" ? String(pulse) : "0");
  };
}
