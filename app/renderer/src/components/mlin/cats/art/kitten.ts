import { CAT_IDS, type CatActivity, type CatGesture } from "../cat-state";
import type { CatPose } from "../cat-pose";
import { KITTENS } from "./kitten-designs";

type SvgAttributes = Record<string, string | number>;
const round = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const pts = (...values: number[]) => values.map(round).join(" ");
const T = (x: number, y: number) => "translate(" + pts(x, y) + ") ";
const R = (angle: number, x = 0, y = 0) => "rotate(" + pts(angle, x, y) + ") ";
const S = (x: number, y = x) => "scale(" + pts(x, y) + ") ";
const M = (...n: number[]) => "M" + pts(...n), Q = (...n: number[]) => "Q" + pts(...n);
const L = (...n: number[]) => "L" + pts(...n), C = (...n: number[]) => "C" + pts(...n);

// Art is emitted once. Only the joints and the paths that actually deform are
// bound to the live painter. A pose change never remounts a layer.
export function makeKitten(index: number, svg?: SVGSVGElement) {
  const id = CAT_IDS[index]!;
  const design = KITTENS[id];
  const { fur, ink, mitten, cheek } = design;
  const puff = id === "puff", ember = id === "ember", inkCat = id === "ink", miso = id === "miso", cloud = id === "cloud";
  let output = "", cursor = 0;
  const elements = svg ? Array.from(svg.querySelectorAll("[data-draw]")) : [];
  const cache: SvgAttributes[] = [];
  function node(tag: string, attrs: SvgAttributes) {
    if (!svg) {
      output += "<" + tag + ' data-draw=""' + Object.entries(attrs).map(([k,v]) => " " + k + '="' + v + '"').join("")
        + (tag === "g" ? ">" : "/>");
      return;
    }
    const element = elements[cursor]!;
    const previous = cache[cursor] ?? (cache[cursor] = {});
    cursor++;
    for (const key in attrs) {
      const value = attrs[key]!;
      if (previous[key] !== value) {
        previous[key] = value;
        element.setAttribute(key, String(value));
      }
    }
  }
  function stamp(markup: string) { if (!svg) output += markup; }
  function group(cls: string, transform = "", opacity = 1) {
    node("g", { class: cls, transform, opacity: round(clamp(opacity)) });
  }
  const end = () => stamp("</g>");
  const path = (d: string, fill = "none", stroke = "none", width = 0) =>
    node("path", { d, fill, stroke, "stroke-width": width });
  const line = (d: string, w = 3.7, s = ink) => path(d, "none", s, w);
  const oval = (x: number, y: number, a: number, b: number, fill: string, ang = 0) =>
    node("ellipse", { cx: round(x), cy: round(y), rx: round(a), ry: round(b), fill, stroke: "none", transform: R(ang, x, y) });

  return function paint(p: CatPose, age = 0, mode: CatActivity | CatGesture = "idle") {
    cursor = 0;
    output = "";
    const { bodyY, bodyX, squish, tilt, dx, dy, gx, gy, blink, happy, sleep, wink, talk, worried,
      earL, earR, tail, heart, z, star, star2, sweat, huh, ball, ballX, ballY, alert, size, shrink,
      chin, step, book, flip, beat, swing, fold, prop, propX, propY, propAngle } = p;
    const cx = 84 + dx, cy = design.headY + dy + 2 + 6 * shrink + 4 * fold;
    const width = design.hip + 6 * shrink + 3 * beat;
    const shift = 84 + step * 5;
    const left = shift - width, right = shift + width;
    const rest = 1 - clamp(book + shrink + swing);
    const facing = inkCat ? -2 : miso ? 2 : cloud ? -3 : 0;
    const tip = tilt + facing * rest;
    const angle = tip * Math.PI / 180;
    // The tail rotates at the rump, trailing the beat. The long plume has less
    // travel than the short bobtail so its tip stays inside the viewBox.
    group("cat-body", T(bodyX, bodyY) + T(84, 132) + S(1 - squish * .52, 1 + squish) + T(-84, -132));
    stamp(`<g fill="${fur}" stroke="${ink}" stroke-width="3.85">`);
    const tuck = Math.max(0, step) * (cloud || inkCat ? 11 : 7);
    group("cat-tail", T(-tuck, fold * 4) + R(tail * (cloud || inkCat ? .42 : miso ? .95 : .69), 112, 113));
    stamp(design.tail);
    end();
    group("torso");
    const spine = M(cx - 26, cy + 15) + C(left - 3, 89, left - 8, 124, left + 5, 129)
      + Q(shift, 137, right - 5, 129) + C(right + 8, 124, right + 3, 89, cx + 26, cy + 15);
    path(spine, fur, ink, 3.9);
    if (ember || inkCat || cloud) {
      path(M(shift - 20, 91) + Q(shift - 26, 132, shift, 130) + Q(shift + 26, 131, shift + 20, 91),
        inkCat ? "#777186" : "#fff9ed");
    }
    if (miso) {
      oval(right - 8, 110, 8, 12, "#ffba69", -13);
      oval(left + 9, 111, 8, 10, "#5d5056", 13);
    }
    for (const s of [-1, 1]) {
      const footX = shift + s * (width - (inkCat ? 11 : 9) - 13 * fold);
      const footY = 127 - 8 * Math.max(0, -step * s) - 4 * fold - (miso ? 2 : 0);
      group("cat-foot", T(footX, footY) + R(s * (miso ? 26 : 7) - 12 * step) + S(miso ? 1.11 : 1, miso ? 1.24 : 1), 1 - fold);
      path("M-11 0C-10 -13 9 -13 11 -1Q13 8 1 8Q-13 9 -11 0Z", mitten, ink, 3.8);
      if (miso) {
        oval(0, 1, 4.3, 3.4, cheek);
        oval(-4, -4, 1.5, 1.6, cheek);
        oval(3, -4, 1.5, 1.6, cheek);
      } else {
        line("M-3 7L-3 4M3 7L3 4", 2.2);
      }
      end();
    }
    end();
    group("cat-head", T(cx, cy) + R(tip) + S(1.025 + chin, 1.055 - chin * .65));
    for (const j of [0,1] as const) {
      const s = j ? 1 : -1, turn = j ? earR : earL;
      group(j ? "ear-right" : "ear-left", R(s * turn * .83, 30 * s, -20) + T(0, -20) + S(1, .91) + T(0, 20));
      stamp(design.ears[j]);
      end();
    }
    stamp(design.face);
    for (const s of [-1, 1]) {
      group("whiskers", T(s * (inkCat ? 40 : 45), 12) + S(s, 1) + R((happy - worried) * 9));
      line("M-3 -2L7 -4M-2 3L5 5", 2.35);
      end();
    }
    // Like the dogs, the kittens use solid bean eyes. One short curve
    // becomes the closed lid, with its bend carrying the expression.
    group("cat-eyes", T(gx * 1.05, gy * .82 + 4));
    if (inkCat) path("M-11 7C-11 1 -5 -1 0 1C6 -1 11 1 11 7Q11 14 0 14Q-11 14 -11 7Z", "#fff1d8");
    for (const s of [-1, 1]) {
      const smile = clamp(happy + (s === 1 ? wink : 0));
      const close = clamp(Math.max(sleep, smile, blink));
      const x = s * design.eyeGap;
      const eyeW = (miso ? 3.45 : inkCat ? 3.65 : 3.35) + size * 4;
      const eyeH = (puff ? 4.45 : cloud ? 3.65 : 4.05) + size * 6;
      oval(s * (inkCat ? 27.5 : 29), 8, 6.5 + happy, 3.6 + happy, cheek, s * -7);
      group("cat-eye", T(x, 0) + R(s * worried * 19));
      const bend = 3.5 * sleep + 1.1 * blink - 5 * smile;
      const half = 5.5 * close, height = (eyeH - eyeW) * (1 - close);
      line(M(-half, -height - bend * .4) + Q(0, bend * 1.45, half, height - bend * .4),
        round(2 * eyeW * (1 - close) + 3.4 * close));
      end();
      group("brow", T(x, -eyeH - 5) + R(s * (worried * 26 + (s < 0 ? 15 * huh : 0))), worried + huh);
      line("M-3 1Q0 -1 3 1", 2.6);
      end();
    }
    group("cat-mouth", T(0, 5.5) + S(ember ? 1.08 : .94, 1));
    const open = clamp(talk + (ember ? .58 : 0) * (1 - sleep) * (1 - worried));
    group("cat-tongue", T(0, .75) + S(.88 + open * .2, Math.max(.04, open)), open * 5);
    path("M-4.7 0Q0 1 4.7 0Q5 9.5 0 9.5T-4.7 0Z", "#ff9487", ink, 2.6);
    end();
    const arc = 4.5 - worried * 7;
    line(M(-7, -.6) + Q(-4, arc, 0, .35) + Q(4, arc, 7, -.6), 3.05);
    end();
    end();
    end();
    // Keep the accessory just below the chin even when the head tilts.
    group("cat-signature", T(cx - 29 * Math.sin(angle), cy + (inkCat ? 31 : 33) - chin * 15)
      + R(p.charm + tip * .65), 1 - shrink - book * 1.6);
    stamp(design.collar);
    end();

    function arm(j: 0 | 1) {
      const sign = j ? 1 : -1;
      const raised = j ? p.padR : p.padL;
      const angle = j ? p.rr : p.lr;
      const shoulder = 84 + dx * .52 + sign * (inkCat ? 17 : miso ? 25 : 22);
      const baseY = 103 + dy * .44 + 7 * shrink;
      const reach = inkCat ? 10 : miso ? 22 : cloud ? 16 : 14;
      const perch = ember ? (j ? -3 : 4) : cloud ? 5 : inkCat ? 4 : puff ? -2 : 0;
      let x = 84 + sign * (reach + 8 * shrink) + dx * .65 + (j ? p.rx : p.lx) + sign * 6 * raised;
      let y = 112 + (j ? p.ry : p.ly) + perch * rest + dy * .36 + 9 * shrink;
      x += sign * (21 + 10 * sign * step) * swing;
      y -= swing * (13 + 10 * step * sign);
      x += ((j ? 113 - 30 * flip : 55) - x) * book;
      y += ((j ? 109 - Math.sin(flip * Math.PI) * 17 : 109) - y) * book;
      x += (84 + sign * 23 - x) * fold;
      y += (126 - y) * fold;

      const vx = x - shoulder, vy = y - baseY;
      const len = Math.hypot(vx, vy), direction = Math.atan2(vy, vx) * 180 / Math.PI - 90;
      const bend = -sign * Math.min(7, len * .25) + angle * .07;
      const w = (inkCat ? 6.7 : 7.8) + raised * 1.3;
      group(j ? "cat-paw" : "cat-paw-left", T(shoulder, baseY) + R(direction));
      group("limb", "", 1 - fold);
      const limb = M(-w, 0) + Q(-w + bend, len * .5, -w, len)
        + C(-w, len + 11, w, len + 11, w, len) + Q(w + bend, len * .5, w, 0);
      path(limb, fur, ink, 3.6);
      if (ember || inkCat || cloud) {
        path(M(-w + 1.9, len - 1) + Q(0, len - 6, w - 1.9, len - 1)
          + C(w - 1.9, len + 9.2, -w + 1.9, len + 9.2, -w + 1.9, len - 1), mitten);
      }
      end();
      end();
      group("pad", T(x, y) + R(angle), raised);
      path("M-10 0C-11 -13 10 -14 10 0Q11 11 0 10Q-11 10 -10 0Z", mitten, ink, 3.3);
      oval(0, 2.6, 4.7, 3.65, "#f58e89");
      for (const k of [-1, 0, 1]) oval(k * 5, -4 + Math.abs(k) * 1.4, 1.65, 1.9, "#f58e89");
      end();
      group("tucked", T(x, y) + R(sign * 6), fold);
      path("M-11 0C-11 -12 11 -12 11 0C11 11 -11 11 -11 0Z", mitten, ink, 3.7);
      line("M-3 7L-3 4M3 7L3 4", 2.3);
      end();
    }
    function notebook() {
        group('cat-book', T(85, 121) + S(.98, .96), book);
        path('M0 -10Q-18 -20 -39 -14L-52 12Q-28 6 0 14Q26 6 52 12L39 -14Q18 -20 0 -10Z', '#fffefa', ink, 3.35);
        line('M0 -9V13', 2.65);
        for (const s of [-1, 1]) {
            line(M(8 * s, -6) + Q(18 * s, -10, 33 * s, -8) + M(8 * s, 0) + Q(19 * s, -4, 30 * s, -2) + M(8 * s, 6) + Q(17 * s, 2, 37 * s, 4), 2.05, '#e4dcd0');
        }
        const q = Math.cos(flip * Math.PI), h = Math.sin(flip * Math.PI);
        const page = 'M0 -10' + Q(18 * q, -19 - h * 23, 39 * q, -14 - h * 17) + L(50 * q, 11 - h * 15) + Q(25 * q, 5 - h * 16, 0, 14) + 'Z';
        group('leaf', '', Math.min(1, h * 9) * Math.min(1, Math.max(0, (.77 - (age + .08) % 0.6 / 0.6) * 17)));
        path(page, '#fffdf5', ink, 2.65);
        line(M(6 * q, -6) + Q(21 * q, -11 - h * 19, 34 * q, -8 - h * 16) + M(6 * q, 1) + Q(18 * q, -6 - h * 17, 31 * q, -1 - h * 15), 1.9, '#e4dcd0');
        end();
        end();
    }
    notebook();
    arm(0);
    arm(1);

    // Props and paws share body coordinates, including the pounce and landing.
    group("cat-prop", T(propX, propY) + R(propAngle) + S(.52 + prop * .48), prop);
    if (puff) {
      stamp(`<g fill="#c4efed" stroke-width="2.4">
        <circle r="7"/><circle cx="10" cy="-13" r="3.7"/>
        <path d="M-3 0Q-3 -3 0 -3" fill="none" stroke="white"/></g>`);
    } else if (ember) {
      stamp(`<g fill="#78cdd2" stroke-width="3.3">
        <path d="M-14 0Q-3 -15 11 -4L19 -10L18 9L10 4Q-3 15 -14 0Z"/>
        <circle cx="-6" cy="-1" r="1.9" fill="${ink}" stroke="none"/>
        <path d="M1 -5L-1 0L1 5M7 -4L5 0L7 4" fill="none" stroke-width="2.4"/></g>`);
    } else if (inkCat) {
      stamp(`<path fill="#ffdc69" stroke-width="3" d="M0 -13L5 -5L14 -3L7 4L8 13L0 9L-9 13L-7 3L-14 -4L-5 -5Z"/>
        <path d="M-3 -2L0 -6" stroke="#fffbea" stroke-width="3"/>`);
    } else if (miso) {
      stamp(`<g stroke-width="3"><path d="M0 27Q3 19 0 5" fill="none"/>
        <path fill="#99cd69" d="M1 23Q-12 24 -11 14Q-3 12 1 23Q4 11 13 14Q11 23 1 23Z"/>
        <path fill="#ff9990" d="M-5 -7C-5 -17 6 -17 6 -7C15 -10 19 1 9 4C15 13 3 16 0 8C-7 17 -16 9 -10 3C-20 -2 -12 -12 -5 -7Z"/>
        <circle r="5" fill="#ffdb6f"/></g>`);
    } else {
      stamp(`<g stroke-width="2.9"><path fill="#fffdfb" d="M-18 -8L19 -8L-6 12L-7 1Z"/>
        <path fill="#c3b3f1" d="M-7 1L19 -8L-3 6L-6 12Z"/></g>`);
    }
    end();
    end(); // ink and fur
    end(); // body
    function fx(cls: string, a: number, x: number, y: number, r = 0) { group(cls, T(x, y) + R(r) + S(.56 + .44 * a), a); }
    function sparkle() { path("M0 -9Q1 -1 8 0Q1 1 0 9Q-1 1 -8 0Q-1 -1 0 -9Z", "#ffdf83", ink, 2.5); end(); }
    fx('glint', star, mode === 'play' ? 26 : 19, mode === 'play' ? 91 : 38 + 2 * Math.sin(age * 6), 7 * Math.sin(age * 5));
    sparkle();
    fx('heart', heart, 145 + 3 * Math.sin(age * 3), 17 + 3 * Math.cos(age * 4), 12);
    path('M0 6C-1 5 -11 -1 -7 -6Q-4 -10 0 -6Q5 -10 8 -6C11 -1 1 6 0 6', '#ffb6a4', ink, 2.4);
    end();
    fx('zzz', z, 119 + age * 5, 48 - 6 * age, -10);
    line('M-4 -5H5L-4 5H5', 3);
    end();
    fx('question', huh, 154, 28 + 3 * Math.sin(age * 3), 12);
    line('M-5 -5C-3 -13 11 -9 5 -2L0 2V4M0 9V9.5', 3.5);
    end();
    fx('sweat', sweat, 141, 45 + 3 * Math.sin(age * 3), -9);
    path('M0 -9C-4 -3 -10 6 0 7Q11 7 0 -9', '#afdae0', ink, 2.3);
    end();
    fx('ball', ball, ballX, ballY, age * 260);
    path('M-8 0A8 8 0 1 0 8 0A8 8 0 1 0 -8 0', '#ffbd91', ink, 2.8);
    line('M-5 -4Q3 -3 5 4M-6 0Q-1 0 1 6', 1.75, '#fffcea');
    end();
    fx('spark', star2, 154, 42 + Math.sin(age * 4) * 3, 6);
    sparkle();
    fx('alert', alert, 84, 14 + 2 * Math.cos(age * 5));
    line('M-7 3L-10 -1M0 0L0 -6M7 3L10 -1', 2.8);
    end();
    if (svg && cursor !== elements.length) throw Error("SVG rig changed");
    return output;
  };
}
