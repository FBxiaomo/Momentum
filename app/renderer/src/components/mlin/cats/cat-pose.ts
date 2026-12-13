import { CAT_IDS, type CatActivity, type CatGesture } from "./cat-state";
import { signaturePose } from "./cat-signature";
export const CAT_POSE_FIELDS = ['bodyY', 'bodyX', 'squish', 'tilt', 'dx', 'dy', 'gx', 'gy', 'blink', 'happy', 'sleep', 'wink', 'talk', 'worried', 'earL', 'earR', 'tail', 'charm', 'lx', 'ly', 'rx', 'ry', 'lr', 'rr', 'padL', 'padR', 'heart', 'z', 'star', 'star2', 'sweat', 'huh', 'ball', 'ballX', 'ballY', 'alert', 'size', 'shrink', 'chin', 'step', 'book', 'flip', 'beat', 'swing', 'fold', 'prop', 'propX', 'propY', 'propAngle'] as const;
export type CatPose = Record<typeof CAT_POSE_FIELDS[number], number>;
export const neutralCatPose = () => Object.fromEntries(CAT_POSE_FIELDS.map(field => [field, 0])) as CatPose;
const { sin, cos } = Math;
const clamp = (n: number) => Math.max(0, Math.min(1, n));
const ease = (n: number) => { const x = clamp(n); return x * x * (3 - 2 * x); };
const windowed = (t: number, a: number, b: number, c: number, d: number) => ease((t - a) / (b - a)) * (1 - ease((t - c) / (d - c)));
export function computeCatPose(i: number, clock: number, age: number, mode: CatActivity | CatGesture, still: boolean, look: readonly [
    number,
    number
]): Partial<CatPose> {
    const speed = [1, 1.19, .91, 1.05, .84][i] ?? 1;
    const dir = i === 1 || i === 3 ? 1 : -1;
    const a = clock * speed, b = age, wave = (f: number, phase = 0) => sin(f * a + phase);
    const hold = (...args: [
        number,
        number,
        number,
        number
    ]) => windowed(b, ...args);
    const breath = wave(1.88), scan = a % 10.6, twitch = a % 7.9, blink = a % 6.4;
    const r: Partial<CatPose> & Pick<CatPose, 'squish' | 'tilt' | 'dy' | 'tail' | 'gx' | 'gy' | 'dx' | 'earL' | 'earR' | 'charm'> = { squish: .01 * breath, tilt: dir * (1.25 + wave(1.28) * 1.45), dy: -.85 * breath, tail: 6 * wave(1.59) + 3 * wave(3.18 + .01),
        gx: look[0] * 3.5, gy: look[1] * 2.2, dx: look[0] * 1.8, earL: windowed(twitch, 2, 2.09, 2.13, 2.33) * 12, earR: windowed(twitch, 2.2, 2.3, 2.32, 2.5) * 5,
        blink: windowed(blink, 1.46, 1.53, 1.59, 1.69) + windowed(blink, 4.9, 4.97, 5.03, 5.14) + windowed(blink, 5.2, 5.27, 5.31, 5.43),
        charm: wave(1.88, -.6) * 2.4 };
    if (mode === 'idle' && Math.abs(look[0]) + Math.abs(look[1]) < .08) {
        const f = windowed(scan, 2.2, 2.55, 3.6, 4.2), h = windowed(scan, 6.7, 7.2, 8.1, 8.75);
        r.gx += dir * (3 * f - 2 * h);
        r.gy -= 1.4 * f;
        r.tilt += dir * (3 * f - 2 * h);
        if (i === 0) {
            r.ly = -7 * h * (1 + wave(7));
            r.ry = -7 * h * (1 - wave(7));
            r.sleep = .95 * h;
            r.charm += 6 * h * wave(7);
        }
        if (i === 1) {
            r.dy -= 4 * f;
            r.size = .12 * f;
            r.earL -= 7 * f;
            r.tail += 12 * h * wave(8);
            r.squish -= .052 * h;
            r.dx += 4 * f;
            r.rx = 9 * f;
            r.ry = -9 * f;
        }
        if (i === 2) {
            r.earR += 13 * f;
            r.gx -= 1.7 * h;
            r.tilt -= 4 * h;
            r.gy -= 3 * h;
            r.earL -= 6 * h;
            r.size = .16 * h;
        }
        if (i === 3) {
            r.rx = -14 * h;
            r.ry = (-7 + 3 * wave(12)) * h;
            r.dy += 4 * h;
            r.charm += 9 * h * wave(6);
            r.gy += 3 * h;
        }
        if (i === 4) {
            r.sleep = h;
            r.talk = windowed(scan, 7.08, 7.48, 7.81, 8.26);
            r.dy += 7 * h;
            r.tilt += 6 * h;
            r.earL += 6 * h;
            r.earR += 6 * h;
        }
    }
    switch (mode) {
        case 'signature':
            Object.assign(r, signaturePose(CAT_IDS[i]!, b));
            r.blink = 0;
            break;
        case 'read': {
            const f = hold(0, .22, 3.24, 3.57), cycle = (b + .08) % .6 / .6;
            r.book = f;
            r.flip = ease((cycle - .16) / .49) * (1 - ease((cycle - .83) / .16));
            r.squish -= .09 * f;
            r.gy = 3 * f;
            r.gx = (1 - 2 * r.flip) * f * 2.6;
            r.tilt = -3 + 4 * r.flip;
            r.dy += 3 * f + 1.5 * cos(cycle * Math.PI * 2);
            r.earR += 8 * r.flip;
            r.tail += 9 * sin(b * 5.236);
            break;
        }
        case 'dance': {
            const f = hold(0, .19, 3.2, 3.58), angle = (b - .21) * Math.PI / [.46, .36, .51, .41, .56][i]!, s = sin(angle), bounce = -cos(angle * 2);
            r.step = f * s;
            r.beat = f * bounce;
            r.swing = f * (i === 4 ? .65 : 1);
            r.ly = i === 0 ? -13 * f * (1 + s) : i === 3 ? -12 * f : 0;
            r.ry = i === 0 ? -13 * f * (1 - s) : i === 3 ? -12 * f : 0;
            r.padL = i === 3 ? f : 0;
            r.padR = i === 3 ? f : 0;
            r.bodyX = 9 * s * f;
            r.bodyY = -(i === 1 ? 10 : i === 2 ? 2 : 5) * f * Math.max(0, -bounce);
            r.tilt = -8 * f * sin(angle - .35);
            r.dx += 4 * s * f;
            r.squish += f * (-.066 * bounce - .03);
            r.dy += 1.7 * f + 3.2 * f * sin(angle * 2 - .6);
            r.tail += 14 * f * cos(angle - .32);
            r.earL += f * (7 + 11 * sin(2 * angle - .46));
            r.earR += f * (6 + 10 * sin(2 * angle - .93));
            r.charm += 15 * f * cos(angle);
            r.star = f * ease(s);
            r.star2 = f * ease(-s);
            r.happy = hold(1.48, 1.63, 2.04, 2.24);
            r.talk = .62 * f;
            break;
        }
        case 'listening':
            r.tilt = dir * (8 + wave(2.4) * 2);
            r.dy -= 3;
            r.gy -= 1;
            r.size = .13;
            r.earL -= 7;
            r.earR += wave(4) * 5 - 4;
            r.tail -= 7;
            r.alert = hold(0, .15, .5, .82);
            break;
        case 'thinking': {
            const s = sin(b * 1.95);
            r.gx = 3.7 * s;
            r.gy = -3;
            r.tilt = -7 * s;
            r.ry = -25 + 2 * cos(b * 4);
            r.rx = i === 3 ? -9 : -2;
            if (i === 2 || i === 4) {
                r.ly = r.ry;
                r.lx = 2;
                r.ry = r.rx = 0;
            }
            r.rr = -18;
            r.tail -= 9;
            r.huh = .96;
            r.earR += 6;
            break;
        }
        case 'replying':
            r.talk = .12 + .83 * Math.pow(sin(b * 10 + sin(b * 5)), 2);
            r.dy += 2 * sin(b * 6);
            r.tilt = 4 * sin(b * 3);
            r.ry = -8 - 8 * sin(4 * b);
            r.rx = 4;
            r.rr = 10 * sin(4 * b);
            r.charm += 6 * sin(5 * b);
            break;
        case 'done': {
            const j = hold(.13, .36, .39, .66), sq = hold(0, .1, .14, .24) + hold(.49, .64, .68, .93);
            r.happy = 1;
            r.talk = .62;
            r.bodyY = -7 * j;
            r.squish += .023 * j - .09 * sq;
            r.dy += 3 * sq;
            r.star = r.star2 = hold(.12, .32, 1.05, 1.7);
            r.charm += 12 * sin(9 * b) * Math.exp(-b * 2);
            r.ry = r.ly = -12 * j;
            r.rx = 6 * j;
            r.lx = -6 * j;
            break;
        }
        case 'error':
            r.worried = 1;
            r.sweat = 1;
            r.tilt = 8;
            r.earL += 16;
            r.earR += 15;
            r.dx -= 4 * hold(0, .15, .22, .46);
            r.tail += 10;
            r.dy += 3;
            break;
        case 'stopped':
            r.sleep = hold(0, .15, .55, .87);
            r.dy = 4 + 3 * hold(0, .23, .34, .67);
            r.squish = -.035;
            r.tail = 10;
            r.earL = r.earR = 6;
            break;
        case 'wave': {
            const f = hold(.05, .35, 1.46, 1.88), s = sin((b - .36) * (i === 1 ? 15 : 11.5));
            r.tilt = -7 * f;
            r.dx -= 3 * f;
            r.ry = (-25 + 6 * cos((b - .36) * 11.5)) * f;
            r.rx = (17 + 8 * s) * f;
            r.rr = (12 + 27 * s) * f;
            r.padR = f;
            r.talk = .77 * f;
            if (i === 2 || i === 4) {
                r.lx = -r.rx;
                r.ly = r.ry;
                r.lr = -r.rr;
                r.rx = r.ry = r.rr = r.padR = 0;
                r.padL = f;
                r.tilt = 7 * f;
                r.dx += 6 * f;
                r.wink = f;
            } else {
                r.happy = f;
            }
            r.tail -= 8 * f;
            r.charm += 9 * f;
            r.star = f;
            r.squish += .025 * f;
            break;
        }
        case 'pet': {
            const f = hold(0, .3, 1.84, 2.21);
            r.sleep = f;
            r.heart = f;
            r.tilt = sin((i === 4 ? 3.5 : 5) * b) * 9 * f;
            r.ly = i === 0 ? -15 * f : 0;
            r.ry = i === 3 ? -14 * f : 0;
            r.dx += sin(5 * b) * 5 * f;
            r.earL += 17 * f;
            r.earR += 14 * f;
            r.squish -= .035 * f;
            r.dy += (2 + 3 * cos(6 * b)) * f;
            r.tail -= 10 * f;
            r.charm -= 9 * sin(5 * b) * f;
            break;
        }
        case 'stretch': {
            const f = hold(.1, .76, 1.87, 2.57);
            r.sleep = f;
            r.talk = hold(.24, .78, 1.48, 2);
            r.squish -= .08 * f;
            r.dy += 11 * f;
            r.chin = .08 * f;
            r.earL += 12 * f;
            r.earR += 12 * f;
            r.lx = -11 * f;
            r.rx = 11 * f;
            r.ly = r.ry = 1 * f;
            r.lr = -22 * f;
            r.rr = 22 * f;
            r.tail -= 24 * f;
            r.shrink = f;
            break;
        }
        case 'nap': {
            const f = hold(.06, .88, 4.38, 5.04);
            r.sleep = hold(0, .45, 4.52, 5.05);
            r.earL += 17 * f;
            r.earR += 15 * f;
            r.tilt = (i === 1 || i === 4 ? -4 : 4) * f;
            r.squish -= .115 * f;
            r.dy += (14 + 1.4 * wave(2.4)) * f;
            r.dx -= 4 * f;
            r.shrink = f;
            r.chin = .13 * f;
            r.fold = f;
            r.tail = 9 * f + 2 * wave(1.5);
            r.z = hold(.7, 1.05, 4.1, 4.47);
            r.lx = -4 * f;
            r.rx = 1 * f;
            break;
        }
        case 'play': {
            const f = hold(0, .22, 2.68, 3.03), j = hold(.61, .9, .96, 1.25), bat = hold(.52, .88, 1.08, 1.39), crouch = hold(.12, .48, .61, .8) + hold(1.03, 1.28, 1.38, 1.76), follow = hold(1.36, 1.8, 2, 2.68);
            r.ball = f;
            r.ballX = 20 + 9 * bat - 9 * follow;
            r.ballY = 124 - 10 * bat - 35 * Math.abs(sin(Math.max(0, b - 1.06) * 5.3)) * Math.exp(-Math.max(0, b - 1.06) * 1.3);
            r.bodyX = -10 * j;
            r.bodyY = -10 * j;
            r.gx = -4 * f;
            r.gy = 3 * f;
            r.dx -= 5 * f;
            r.tilt = -7 * f + 10 * bat;
            r.squish -= .085 * crouch;
            r.tail -= 15 * f;
            r.lx = -36 * bat;
            r.ly = 9 * bat;
            r.lr = -32 * bat;
            r.size = .16 * f;
            r.earL -= 5 * f;
            r.star = hold(.99, 1.14, 1.29, 1.54);
            break;
        }
        case 'knead': {
            const f = hold(.05, .43, 2.7, 3.1), s = sin(8.6 * b);
            r.ly = -6 * f * (1 + s);
            r.ry = -6 * f * (1 - s);
            r.dx += 3 * s * f;
            r.tilt = 4 * s * f;
            r.dy += 3 * f;
            r.sleep = f;
            r.heart = hold(1.1, 1.48, 2.65, 3);
            r.charm += 9 * s * f;
            break;
        }
        case 'wink': {
            const f = hold(.1, .32, 1.15, 1.67);
            r.wink = f;
            r.star = r.star2 = f;
            r.tilt = 8 * f;
            r.talk = .66 * f;
            r.earL += 10 * f;
            r.rx = 3 * f;
            r.ry = -17 * f;
            r.rr = 19 * f;
            break;
        }
        case 'peek': {
            const f = hold(0, .36, 2, 2.5), s = hold(.3, .68, 1.28, 1.63);
            r.ly = r.ry = -38 * f + 19 * s;
            if (i === 2 || i === 3) r.ly -= 18 * s;
            r.dy += 13 * f;
            r.lx = (i === 3 ? 7 : i === 2 ? -5 : 0) * f;
            r.rx = -r.lx;
            r.lr = -12 * f;
            r.rr = 12 * f;
            r.sleep = f - s;
            r.gy = -2 * s;
            r.tilt = -5 * s;
            r.size = .12 * s;
            r.earR += 11 * f;
            r.alert = s;
            break;
        }
        case 'love': {
            const f = hold(0, .4, 1.9, 2.28);
            r.ly = r.ry = -19 * f;
            r.lx = 8 * f;
            r.rx = -8 * f;
            r.lr = 21 * f;
            r.rr = -21 * f;
            r.happy = f;
            r.talk = .76 * f;
            r.heart = f;
            r.star2 = f;
            r.tilt = dir * 6 * f;
            r.charm += 6 * f;
            break;
        }
    }
    if (still) {
        r.blink = 0;
        r.bodyY = 0;
        r.bodyX = 0;
    }
    return r;
}
