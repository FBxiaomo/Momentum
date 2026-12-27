// Momentum 灵感光场 3.0 · independent spectral fields and Frost Studio 2.1 material
export const fields = (() => {
    'use strict';
    const defs = [
        ['tides', '双侧潮汐', '3s', '两侧弧形光幕 · 冷暖相逢'],
        ['folded', '薄纱褶皱', '5s', '宽窄交叠的透明褶皱'],
        ['bridge', '极光桥', '12s', '由左下连向右上的渐隐光脊'],
        ['horizon', '雾光地平', '19s', '低位宽弧与柔软散射'],
        ['twist', '旋臂轻涌', '26s', '反向旋转的双瓣光晕'],
        ['orbs', '边界珠光', '30s', '被画面裁切的柔润光球'],
        ['eclipse', '日蚀弧', '31s', '偏置不完整光环'],
        ['marble', '流体折光', '37–38s', '斜向推移的面状柔光'],
        ['corona', '双向光域', '46s', '左右对峙的斜向光域'],
        ['seas', '双岸雾海', '55s', '上下两片起伏光海 · 光泽交错'],
        ['dawn', '晨曦弧', '53–54s', '从顶部散开的暖色雾光'],
        ['organic', '丝绸折光', '59.5–60s', '不同方向交错的薄光面'],
        ['ribbon', '潮落曲面', '61s', '低振幅弯曲薄光边与大面雾'],
        ['diffused', '虚焦星芒', '63–64s', '一隅散开的小型光核'],
        ['prism', '折射幕', '68s', '不对称彩色柔光面'],
        ['converge', '灵感交汇', '69–71s', '偏心多个渐隐光束']
    ];
    // Each theme is selected from an individual scene in the reference; brand colors
    // remain optional neighboring spectral tones, rather than a global tint.
    const palette = {
        // [p emitter RGB, r emitter RGB, third spectral RGB, dark base RGB, light paper RGB, Chinese labels]
        tides: [[32, 207, 238], [236, 36, 111], [150, 107, 245], [9, 19, 29], [234, 248, 250], "冰青·玫红"],
        folded: [[33, 177, 154], [181, 211, 76], [119, 157, 242], [10, 24, 25], [242, 250, 237], "松石·橄榄金"],
        bridge: [[61, 130, 247], [247, 94, 78], [143, 232, 249], [15, 20, 38], [238, 242, 253], "青蓝·绯橙"],
        horizon: [[28, 200, 238], [105, 87, 246], [174, 237, 252], [10, 15, 30], [230, 244, 252], "碧蓝·靛紫"],
        twist: [[73, 99, 249], [77, 227, 226], [190, 255, 247], [13, 22, 31], [238, 246, 250], "靛蓝·冰青"],
        orbs: [[187, 61, 247], [245, 99, 196], [110, 179, 255], [23, 13, 42], [249, 238, 250], "兰紫·玫粉"],
        eclipse: [[41, 131, 246], [246, 72, 196], [187, 179, 255], [17, 15, 34], [243, 239, 253], "电蓝·莓紫"],
        marble: [[47, 159, 166], [215, 103, 124], [247, 178, 138], [22, 25, 33], [245, 240, 242], "烟青·陶红"],
        corona: [[39, 194, 244], [244, 102, 59], [174, 222, 251], [13, 19, 30], [242, 244, 248], "洋蓝·橙红"],
        seas: [[27, 185, 245], [95, 172, 158], [178, 232, 246], [8, 22, 30], [228, 246, 248], "深湾·海青"],
        dawn: [[240, 76, 43], [255, 188, 77], [255, 226, 141], [32, 17, 26], [252, 242, 226], "日金·朱橙"],
        organic: [[93, 139, 251], [211, 62, 220], [150, 228, 255], [18, 19, 44], [239, 243, 253], "冰蓝·紫绯"],
        ribbon: [[77, 216, 220], [134, 84, 249], [165, 229, 249], [14, 24, 37], [237, 247, 250], "水青·蓝紫"],
        diffused: [[239, 89, 41], [253, 182, 72], [255, 237, 168], [30, 18, 20], [255, 244, 225], "焰红·琥珀"],
        prism: [[25, 189, 246], [167, 232, 80], [173, 249, 213], [11, 26, 27], [236, 249, 238], "翠青·春绿"],
        converge: [[109, 179, 239], [235, 83, 146], [248, 222, 239], [25, 18, 35], [250, 238, 248], "雾蓝·玫瑰"]
    };
    const presets = defs.map(([id, name, at, description]) => ({ id, name, at, description, palette: palette[id][5], period: [30, 28, 32, 34, 13, 15, 12, 32, 30, 34, 35, 25, 29, 14, 28, 26][defs.findIndex(d => d[0] === id)], colors: palette[id].slice(0, 3).map(a => '#' + a.map(x => x.toString(16).padStart(2, '0')).join('')) }));
    const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(v, b)), mix = (a, b, t) => a + (b - a) * t, sm = t => (t = clamp(t), t * t * (3 - 2 * t)), sqrt = Math.sqrt, abs = Math.abs, sin = Math.sin, cos = Math.cos, expTable = new Float32Array(4097);
    for (let i = 0; i < expTable.length; i++) {
        let d = i / 800;
        expTable[i] = Math.exp(-d * d / 2);
    }
    const G = x => expTable[Math.min(4096, abs(x * 800) | 0)], s = Math.sin;
    function blob(x, y, cx, cy, sx, sy, ang = 0) { let d = x - cx, e = y - cy, c = Math.cos(ang), s = Math.sin(ang); return G((c * d + s * e) / sx) * G((-s * d + c * e) / sy); }
    function edge(d, thin, wide, side) { return .66 * G(d / (side * d > 0 ? wide : thin)) + .34 * G(d / (thin * .83)); }
    function warp(x, y) { return .018 * s(x * 9 + y * 5) + .016 * s(y * 14 - x * 6) + .007 * s(y * 20 + x * 19); }
    function ray(x, y, cx, cy, a, width, spread, len) { let dx = x - cx, dy = y - cy, h = dx * cos(a) + dy * sin(a), d = -dx * sin(a) + dy * cos(a), forward = sm((h + .055) / .14); return G(d / (width + spread * Math.max(0, h))) * G((h - .24) / len) * forward; }
    function field(id, x, y, a, phase = 0) {
        let p = 0, r = 0, n = 0, d, e, f, z, angle, u, v, h, wa, dx = 0, dy = 0, scale = 1, rot = 0;
        const t = 6.283185307179586 * ((phase % 1 + 1) % 1), phaseX = x, da = k => sin(t + k) - sin(k), db = k => sin(2 * t + k) - sin(k);
        switch (id) {
            case 'tides':
                x += .033 * (sin(t + 3.3 * y) - sin(3.3 * y)) * (1 - sm(x));
                x -= .043 * (sin(t + 4.2 * y + 1.2) - sin(4.2 * y + 1.2)) * sm(x);
                y += .024 * (sin(t + 5 * x) - sin(5 * x));
                d = x - (-.10 + .45 * s((y + .12) * 2.7) + .08 * y * y);
                e = x - (1.075 - .49 * s((y + .13) * 3.5) + .06 * y);
                r = edge(d, .043, .25, -1) * (.96 + .12 * s(y * 6)) + blob(x, y, .045, .68, .25, .39, .18) * .32;
                p = edge(e, .057, .26, 1) * (.79 + .26 * s(y * 4 + .2)) + blob(x, y, .98, .19, .34, .5, -.4) * .44;
                n = .17 * (G(d / .055) + G(e / .05));
                p *= 1 + .14 * da(4.2 * y - .5);
                r *= 1 + .16 * da(phaseX + 1.7);
                break;
            case 'folded':
                y += .027 * da(9 * x + .9) + .011 * db(13 * x - 3 * y);
                x += .018 * da(y * 5);
                d = y - (.78 - .76 * x + .11 * s(5 * x + .5));
                e = y - (.96 - .86 * x + .067 * s(6 * x - 1));
                f = y - (1.10 - .85 * x + .075 * s(5 * x + 1));
                p = edge(d, .019, .12, 1) * (.55 + .25 * x) + edge(f, .025, .12, -1) * .82;
                r = edge(e, .017, .094, 1) * (.43 + .56 * x) + blob(x, y, .83, .43, .27, .28) * .34;
                n = .26 * G(f / .028) + .11 * G(d / .019);
                p *= 1 + .14 * da(7 * x + .2);
                r *= 1 + .14 * da(7 * x - 1.1);
                n *= 1 + .20 * da(9 * x);
                break;
            case 'bridge':
                y += .038 * da(4.6 * x + .3) * (.24 + .76 * sm(x));
                x += .022 * db(3 * y + x);
                d = y - (.78 - .63 * sm((x - .02) / .69) + .07 * sm((x - .74) / .36));
                e = d - .065 - .04 * s(x * 7);
                z = sm((x - .02) / .76);
                f = edge(d, .017, .103, 1) * (.42 + .40 * G((x - .62) / .29));
                h = G(e / .072) * .31;
                r = f * (1 - z) + h * (1 - z) + blob(x, y, -.12, .84, .30, .19, .3) * .34;
                p = (f * .89 + h) * z + blob(x, y, 1.15, .43, .32, .15) * .22;
                n = .73 * f * G((x - .57) / .22);
                p *= 1 + .15 * da(7 * x);
                r *= 1 + .12 * da(6 * x - 2);
                n *= 1 + .25 * da(10 * x - 1.2);
                break;
            case 'horizon':
                y += .035 * da(3.8 * x) + .018 * db(5.4 * x);
                x += .024 * da(4 * y);
                d = y - (1.03 - .38 * G((x - .57) / .43));
                p = G((d - .015) / .23) * (.73 + .24 * x);
                r = G((d + .07) / .17) * G((x - .15) / .46) * .82;
                n = G((d - .014) / .09) * .42;
                p *= 1 + .12 * da(3.5 * x);
                r *= 1 + .09 * da(6 * x + 1);
                n *= 1 + .18 * da(4 * x);
                break;
            case 'twist':
                dx = (x - .50) * a;
                dy = y - .43;
                x = .50 + (cos(t) * dx + sin(t) * dy) / a;
                y = .43 - sin(t) * dx + cos(t) * dy;
                u = (x - .50) * a;
                v = y - .43;
                h = sqrt(u * u + v * v);
                angle = Math.atan2(v, u);
                e = angle + 3.4 * h;
                z = cos(e + 1.0);
                d = h - .28 - .15 * sin(e + 1.0);
                p = G(d / .16) * sm((z + .19) / .97) * .95;
                r = G((h - .39 - .17 * sin(e - 2.14)) / .15) * sm((-z + .17) / .91) * 1.01;
                n = .34 * G(d / .11) * sm((z + .19) / .97) + .21 * G(h / .19);
                n *= 1 + .10 * da(4 * x);
                break;
            case 'orbs':
                x += .048 * da(3.7 * y + 4.3 * x) + .012 * db(8 * y);
                y += .048 * da(5.2 * x - 2.1 * y + 1);
                // A cluster of three partially clipped pearl forms, with individually rounded volume.
                d = sqrt(Math.pow((x + .03) * a, 2) + Math.pow(y - .08, 2));
                e = sqrt(Math.pow((x - .96) * a, 2) + Math.pow(y - .36, 2));
                f = sqrt(Math.pow((x - .50) * a, 2) + Math.pow(y - 1.16, 2));
                r = (1 - sm((d - .43) / .17)) * .89 + (1 - sm((f - .47) / .19)) * .66 + blob(x, y, .15, .11, .28, .40) * .24;
                p = (1 - sm((e - .47) / .18)) * .96 + blob(x, y, .86, .52, .29, .35) * .31;
                n = .44 * blob(x, y, .02, .04, .16, .25) + .42 * blob(x, y, .99, .31, .16, .17) + .10 * G((d - .40) / .043);
                p *= 1 + .15 * da(3.5 * y - 1);
                r *= 1 + .14 * da(4 * x + 1.3);
                n *= 1 + .20 * db(x + y);
                break;
            case 'eclipse':
                dx = (x - .76) * a;
                dy = y - .39;
                x = .76 + (cos(t) * dx + sin(t) * dy) / a;
                y = .39 - sin(t) * dx + cos(t) * dy;
                u = (x - .76) * a;
                v = y - .39;
                h = sqrt(u * u + v * v);
                angle = Math.atan2(v, u);
                d = h - .47;
                z = .25 + .75 * (.5 + .5 * cos(angle - 1.8));
                wa = sm((.20 + cos(angle + .2)) / .60);
                p = G(d / .064) * z * (.66 + .35 * wa) + G((d - .035) / .20) * .48;
                r = G((d + .01) / .095) * (.18 + .75 * (.5 + .5 * cos(angle - 2.4))) * (1 - .50 * wa);
                n = .32 * G(d / .045) * z;
                n *= 1 + .14 * da(6 * x + 3 * y);
                break;
            case 'marble':
                x += .044 * da(6 * y + 3 * x) + .016 * db(x - y * 2);
                y += .040 * da(4 * x - 2 * y) + .015 * db(5 * x);
                d = x + .16 * sin(y * 5.5 + .7) + .1 * s(y * 9 + x * 4) + warp(x, y);
                e = y + .17 * s(x * 5.5 + y * 4);
                f = d - .68 - .075 * sin(e * 8.3);
                p = G(f / .27) * (.49 + .52 * G((e - .67) / .44)) + edge(f, .045, .18, 1) * .21 + blob(x, y, .22, .89, .23, .26) * .26;
                r = blob(d, e, .25, .34, .28, .43, .38) * .94 + blob(d, e, .93, .96, .28, .29) * .35 + G((f + .22) / .115) * G((e - .08) / .51) * .27;
                n = .24 * G((f + .025) / .095) * G((e - .68) / .37);
                p *= 1 + .10 * da(3 * x - 4 * y);
                r *= 1 + .11 * da(2 * x + 5 * y);
                n *= 1 + .15 * da(5 * x + y);
                break;
            case 'corona':
                x += .058 * da(3.1 * y - 2.8 * x);
                y += .030 * da(3 * x + 2 * y + 1);
                d = y - (.30 + .30 * x + .065 * s(x * 4));
                e = y - (.69 - .21 * x + .055 * s(5 * x));
                r = G(d / .24) * G((x + .09) / .55) * 1.1 + G((d + .055) / .065) * G((x + .13) / .46) * .18;
                p = G(e / .22) * G((x - 1.03) / .54) * 1.16 + G((e - .025) / .06) * G((x - 1.12) / .45) * .25;
                n = .33 * G((e - .015) / .10) * G((x - 1.0) / .29);
                p *= 1 + .15 * da(4 * x - 1.8);
                r *= 1 + .14 * da(4 * x + .9);
                n *= 1 + .18 * da(3 * x + 4 * y);
                break;
            case 'seas':
                y += .032 * da(8 * x + 3 * y) + .018 * db(5 * x - y);
                x += .022 * da(3 * y + 2 * x);
                d = y - (.14 + .09 * sin(x * 5.4) + .045 * sin(x * 10.1 + 1.3));
                e = y - (.95 - .17 * sin(x * 4.4 - 1.1) - .04 * sin(x * 10.1));
                p = G((e + .02) / .16) * (.66 + .33 * G((x - .8) / .37)) + .29 * G((e + .06) / .24);
                r = G((d - .012) / .16) * (.59 + .28 * G((x - .21) / .27)) + .23 * G((d - .05) / .21);
                n = .30 * G((e - .027) / .065) * G((x - .7) / .39);
                p *= 1 + .11 * da(5 * x + 1.8);
                r *= 1 + .1 * da(5 * x - .5);
                n *= 1 + .18 * db(4 * x);
                break;
            case 'dawn':
                y += .049 * da(3.4 * x - 2 * y) + .017 * db(4.3 * x);
                x += .025 * da(3 * y + x);
                d = y - (.055 + .22 * G((x - .5) / .53) + .085 * s(3 * x + 2));
                p = G((d - .11) / .28) * G((x - .83) / .48) * .73;
                r = G((d + .09) / .24) * (.56 + .48 * G((x - .34) / .42));
                n = .47 * G((d + .065) / .12) * G((x - .35) / .39);
                p *= 1 + .13 * da(2.7 * x + .8);
                r *= 1 + .13 * da(3.7 * x - 1.6);
                n *= 1 + .17 * da(3 * x);
                break;
            case 'organic':
                x += .037 * da(5 * y - 3 * x) + .014 * db(5 * x + y);
                y += .046 * da(4 * x + 3 * y);
                d = y - (-.08 + .87 * x + .30 * x * x + .05 * s(x * 7));
                e = y - (-.45 + 1.02 * x + .32 * x * x);
                p = edge(d, .022, .13, -1) * (.56 + .37 * G((x - .32) / .38)) + edge(e, .024, .16, 1) * .72;
                r = edge(d - .065, .022, .087, -1) * (.13 + .63 * G((x - .85) / .33)) + blob(x, y, .79, .99, .25, .28) * .3;
                n = .29 * (G(d / .031) + G(e / .027));
                p *= 1 + .14 * da(6 * y);
                r *= 1 + .14 * da(6 * y + 2);
                n *= 1 + .17 * da(7 * x - 3 * y);
                break;
            case 'ribbon':
                y += .040 * da(7.5 * x + .3) + .013 * db(9.4 * x);
                x += .018 * da(4 * y);
                d = y - (.30 + .13 * sin(4.0 * x - 1.1) - .19 * sm((x - .64) / .40));
                e = d - .035;
                p = edge(d, .018, .16, 1) * (.76 + .18 * s(3 * x)) + G((d - .09) / .21) * .38;
                r = edge(e, .027, .13, -1) * G((x - .76) / .45) * .79;
                n = .27 * G(d / .035);
                p *= 1 + .13 * da(8 * x + .1);
                r *= 1 + .16 * da(7 * x + 1.2);
                n *= 1 + .19 * da(9 * x);
                break;
            case 'diffused':
                dx = x - .71;
                dy = y - .23;
                scale = 1 + .095 * da(.8);
                x = .71 + dx * scale + .028 * da(0);
                y = .23 + dy * scale + .038 * da(1.57079632679);
                u = (x - .71) * a;
                v = y - .23;
                h = sqrt(u * u + v * v);
                z = Math.atan2(v, u);
                r = G(h / .30) * 1.02;
                p = G(h / .51) * .62 + G((h - .28 - .042 * cos(z * 3)) / .13) * .35;
                n = G(h / .17) * .65;
                p *= 1 + .13 * da(4 * x);
                r *= 1 + .10 * da(5 * y);
                n *= 1 + .16 * da(0);
                break;
            case 'prism':
                x += .040 * da(3 * x + 6 * y) + .022 * db(7 * y);
                y += .039 * da(4 * x - 3 * y);
                u = (x - .21) * a;
                v = y - .87;
                h = sqrt(u * u + v * v);
                angle = Math.atan2(v, u);
                d = h - .71 - .095 * s(angle * 4) * sm(h / .35);
                z = sm((y - .11) / .70);
                p = G(d / .20) * sm((.7 + cos(angle + .34)) / .9) * (.65 + .2 * z) + blob(x, y, .07, .78, .25, .25) * .20;
                r = G((d + .12) / .24) * G((x - .75) / .51) * 1.07;
                n = .39 * G((d + .03) / .095) * G((x - .58) / .40);
                p *= 1 + .13 * da(6 * y + .7);
                r *= 1 + .13 * da(4 * x + 2);
                n *= 1 + .18 * da(6 * x + y);
                break;
            case 'converge':
                dx = (x - .65) * a;
                dy = y - .40;
                rot = .13 * da(.6);
                x = .65 + (cos(rot) * dx + sin(rot) * dy) / a + .018 * da(0);
                y = .40 - sin(rot) * dx + cos(rot) * dy + .022 * da(1.57079632679);
                p = ray(x, y, .65, .40, 3.52, .034, .20, .49) * .85 + ray(x, y, .65, .40, 4.62, .031, .10, .54) * .42 + ray(x, y, .65, .40, 1.96, .04, .23, .43) * .55;
                r = ray(x, y, .65, .40, .31, .027, .24, .57) * .79 + ray(x, y, .65, .40, 2.65, .05, .23, .48) * .49 + blob(x, y, .66, .39, .13, .15) * .55;
                n = .30 * blob(x, y, .65, .40, .09, .11);
                p *= 1 + .12 * da(5 * x + 2 * y);
                r *= 1 + .13 * da(4 * y + 3 * x);
                n *= 1 + .18 * da(4 * x + 4 * y);
                break;
        }
        return [p, r, n];
    }
    const cache = new Map();
    function sample(id, x, y, a = 1.777, theme = 'dark', phase = 0) {
        if (!palette[id])
            id = defs[0][0];
        a = clamp(a, .75, 2.65);
        const light = theme === 'light', [P, R, N, D, L] = palette[id], paperInk = (['tides', 'bridge', 'ribbon', 'converge'].includes(id) ? .77 : .68);
        const [p, r, n] = field(id, x, y, a, phase), wp = 1 - Math.exp(-.97 * p), wr = 1 - Math.exp(-.97 * r), wn = 1 - Math.exp(-.90 * n), spectrum = 1 - (1 - wp) * (1 - wr) * (1 - wn);
        // Light marble: separate rose and ice with lavender instead of mixing complementary inks.
        if (light && id === 'marble') {
            const u = x + .14 * (wp - wr), low = sm((y - .10) / .72);
            const rose = sm(1 - u / .58), ice = sm((u - .39) / .58);
            const haze = sm((y - .53) / .47);
            const channel = (lilac, pink, peach, blue, mint, paper) =>
                mix(mix(mix(lilac, mix(pink, peach, low), rose), mix(blue, mint, low), ice), paper, haze);
            return [channel(218, 245, 251, 207, 218, 250), channel(213, 212, 230, 233, 244, 250),
                channel(242, 228, 224, 248, 236, 251)];
        }
        const energy = wp + wr + wn + .000001, q0 = (P[0] * wp + R[0] * wr + N[0] * wn) / energy, q1 = (P[1] * wp + R[1] * wr + N[1] * wn) / energy, q2 = (P[2] * wp + R[2] * wr + N[2] * wn) / energy;
        let dr, dg, db;
        if (light) {
            const ink = paperInk * spectrum, base = .98 + .02 * y;
            dr = L[0] * base * (1 - ink) + q0 * ink;
            dg = L[1] * base * (1 - ink) + q1 * ink;
            db = L[2] * base * (1 - ink) + q2 * ink;
            const mist = wn * .10;
            dr = mix(dr, 251, mist);
            dg = mix(dg, 250, mist);
            db = mix(db, 252, mist);
        }
        else {
            const glow = Math.pow(clamp(spectrum), 1.12), core = wn * .17;
            dr = D[0] * (1 - glow) + q0 * glow + core * 205;
            dg = D[1] * (1 - glow) + q1 * glow + core * 208;
            db = D[2] * (1 - glow) + q2 * glow + core * 216;
        }
        return [clamp(dr, 0, 255), clamp(dg, 0, 255), clamp(db, 0, 255)];
    }
    function render(id, w, h, theme = 'dark', phase = 0) {
        if (!palette[id])
            id = defs[0][0];
        w = Math.max(2, w | 0);
        h = Math.max(2, h | 0);
        phase = ((phase % 1) + 1) % 1;
        if (phase === 0 && cache.has(id + '|' + theme + '|' + w + '|' + h))
            return cache.get(id + '|' + theme + '|' + w + '|' + h);
        const a = clamp(w / h, .75, 2.65), bytes = new Uint8ClampedArray(w * h * 4);
        for (let j = 0, i = 0; j < h; j++) {
            let y = j / (h - 1);
            for (let k = 0; k < w; k++, i += 4) {
                let x = k / (w - 1), [r, g, b] = sample(id, x, y, a, theme, phase);
                bytes[i] = r;
                bytes[i + 1] = g;
                bytes[i + 2] = b;
                bytes[i + 3] = 255;
            }
        }
        const out = { width: w, height: h, data: bytes, id, theme, phase };
        if (phase === 0) {
            cache.set(id + '|' + theme + '|' + w + '|' + h, out);
            while (cache.size > 3)
                cache.delete(cache.keys().next().value);
        }
        return out;
    }
    function paint(canvas, id, theme = 'dark', opts = {}) {
        const rect = canvas.getBoundingClientRect(), w = rect.width || canvas.clientWidth || 960, h = rect.height || canvas.clientHeight || 540, l = opts.sizeLimit || 960, sc = Math.min(1, l / Math.max(w, h), 630 / Math.min(w, h));
        const out = render(id, Math.max(2, Math.round(w * sc)), Math.max(2, Math.round(h * sc)), theme, opts.phase || 0);
        canvas.width = out.width;
        canvas.height = out.height;
        const ctx = canvas.getContext('2d', { alpha: false });
        const image = ctx.createImageData(out.width, out.height);
        image.data.set(out.data);
        ctx.putImageData(image, 0, 0);
        return { width: out.width, height: out.height, id: out.id, theme: out.theme };
    }
    const glsl = `// GLSL ES 100; wrapper provides precision and fragment uniforms.
float mi_G(float d){return exp(-0.5*d*d);}
float mi_sm(float d){return smoothstep(0.0,1.0,d);}
float mi_s(float d){return sin(d);}
float mi_da(float t,float k){return sin(t+k)-sin(k);}
float mi_db(float t,float k){return sin(2.0*t+k)-sin(k);}
float mi_blob(float x,float y,float cx,float cy,float sx,float sy,float angle){vec2 z=vec2(x-cx,y-cy);float c=cos(angle),s=sin(angle);return mi_G(dot(z,vec2(c,s))/sx)*mi_G(dot(z,vec2(-s,c))/sy);}
float mi_blob(float x,float y,float cx,float cy,float sx,float sy){return mi_blob(x,y,cx,cy,sx,sy,0.0);}
float mi_edge(float d,float thin,float wide,float side){return 0.66*mi_G(d/(side*d>0.0?wide:thin))+0.34*mi_G(d/(thin*0.83));}
float mi_warp(float x,float y){return 0.018*sin(x*9.0+y*5.0)+0.016*sin(y*14.0-x*6.0)+0.007*sin(y*20.0+x*19.0);}
float mi_ray(float x,float y,float cx,float cy,float a,float width,float spread,float len){float dx=x-cx,dy=y-cy,h=dx*cos(a)+dy*sin(a),d=-dx*sin(a)+dy*cos(a),f=mi_sm((h+0.055)/0.14);return mi_G(d/(width+spread*max(0.0,h)))*mi_G((h-0.24)/len)*f;}
vec3 mi_field(float id,vec2 uv,float a,float phase){
 float x=uv.x,y=uv.y,px=x,t=6.283185307179586*fract(phase);
 float p=0.0,r=0.0,n=0.0,d=0.0,e=0.0,f=0.0,z=0.0,angle=0.0,u=0.0,v=0.0,h=0.0,wa=0.0,dx=0.0,dy=0.0,scale=1.0,rot=0.0;
if(id<0.5){
x+=0.033*(sin(t+3.3*y)-sin(3.3*y))*(1.0-mi_sm(x)); x-=0.043*(sin(t+4.2*y+1.2)-sin(4.2*y+1.2))*mi_sm(x); y+=0.024*(sin(t+5.0*x)-sin(5.0*x));d=x-(-0.10+0.45*mi_s((y+0.12)*2.7)+0.08*y*y);e=x-(1.075-0.49*mi_s((y+0.13)*3.5)+0.06*y);
 r=mi_edge(d,0.043,0.25,-1.0)*(0.96+0.12*mi_s(y*6.0))+mi_blob(x,y,0.045,0.68,0.25,0.39,0.18)*0.32;
 p=mi_edge(e,0.057,0.26,1.0)*(0.79+0.26*mi_s(y*4.0+0.2))+mi_blob(x,y,0.98,0.19,0.34,0.5,-0.4)*0.44;n=0.17*(mi_G(d/0.055)+mi_G(e/0.05));p *= 1.0+0.14*mi_da(t,4.2*y-0.5);r *= 1.0+0.16*mi_da(t,px+1.7);
}
else if(id<1.5){
y+=0.027*mi_da(t,9.0*x+0.9)+0.011*mi_db(t,13.0*x-3.0*y);x+=0.018*mi_da(t,y*5.0);d=y-(0.78-0.76*x+0.11*mi_s(5.0*x+0.5));e=y-(0.96-0.86*x+0.067*mi_s(6.0*x-1.0));f=y-(1.10-0.85*x+0.075*mi_s(5.0*x+1.0));
 p=mi_edge(d,0.019,0.12,1.0)*(0.55+0.25*x)+mi_edge(f,0.025,0.12,-1.0)*0.82;r=mi_edge(e,0.017,0.094,1.0)*(0.43+0.56*x)+mi_blob(x,y,0.83,0.43,0.27,0.28)*0.34;n=0.26*mi_G(f/0.028)+0.11*mi_G(d/0.019);p*=1.0+0.14*mi_da(t,7.0*x+0.2); r*=1.0+0.14*mi_da(t,7.0*x-1.1); n*=1.0+0.20*mi_da(t,9.0*x);
}
else if(id<2.5){
y+=0.038*mi_da(t,4.6*x+0.3)*(0.24+0.76*mi_sm(x));x+=0.022*mi_db(t,3.0*y+x);d=y-(0.78-0.63*mi_sm((x-0.02)/0.69)+0.07*mi_sm((x-0.74)/0.36));e=d-0.065-0.04*mi_s(x*7.0);
 z=mi_sm((x-0.02)/0.76);f=mi_edge(d,0.017,0.103,1.0)*(0.42+0.40*mi_G((x-0.62)/0.29)); h=mi_G(e/0.072)*0.31;
 r=f*(1.0-z)+h*(1.0-z)+mi_blob(x,y,-0.12,0.84,0.30,0.19,0.3)*0.34;p=(f*0.89+h)*z+mi_blob(x,y,1.15,0.43,0.32,0.15)*0.22;n=0.73*f*mi_G((x-0.57)/0.22);p*=1.0+0.15*mi_da(t,7.0*x);r*=1.0+0.12*mi_da(t,6.0*x-2.0);n*=1.0+0.25*mi_da(t,10.0*x-1.2);
}
else if(id<3.5){
y+=0.035*mi_da(t,3.8*x)+0.018*mi_db(t,5.4*x);x+=0.024*mi_da(t,4.0*y);d=y-(1.03-0.38*mi_G((x-0.57)/0.43));p=mi_G((d-0.015)/0.23)*(0.73+0.24*x);r=mi_G((d+0.07)/0.17)*mi_G((x-0.15)/0.46)*0.82;n=mi_G((d-0.014)/0.09)*0.42;p*=1.0+0.12*mi_da(t,3.5*x);r*=1.0+0.09*mi_da(t,6.0*x+1.0);n*=1.0+0.18*mi_da(t,4.0*x);
}
else if(id<4.5){
dx=(x-0.50)*a;dy=y-0.43;x=0.50+(cos(t)*dx+sin(t)*dy)/a;y=0.43-sin(t)*dx+cos(t)*dy;u=(x-0.50)*a;v=y-0.43;h=sqrt(u*u+v*v);angle=atan(v,u);
 e=angle+3.4*h;z=cos(e+1.0);d=h-0.28-0.15*sin(e+1.0);
 p=mi_G(d/0.16)*mi_sm((z+0.19)/0.97)*0.95;
 r=mi_G((h-0.39-0.17*sin(e-2.14))/0.15)*mi_sm((-z+0.17)/0.91)*1.01;
 n=0.34*mi_G(d/0.11)*mi_sm((z+0.19)/0.97)+0.21*mi_G(h/0.19);n*=1.0+0.10*mi_da(t,4.0*x);
}
else if(id<5.5){
x+=0.048*mi_da(t,3.7*y+4.3*x)+0.012*mi_db(t,8.0*y);y+=0.048*mi_da(t,5.2*x-2.1*y+1.0);// A cluster of three partially clipped pearl forms, with individually rounded volume.
 d=sqrt((((x+0.03)*a)*((x+0.03)*a))+((y-0.08)*(y-0.08)));e=sqrt((((x-0.96)*a)*((x-0.96)*a))+((y-0.36)*(y-0.36)));f=sqrt((((x-0.50)*a)*((x-0.50)*a))+((y-1.16)*(y-1.16)));
 r=(1.0-mi_sm((d-0.43)/0.17))*0.89+(1.0-mi_sm((f-0.47)/0.19))*0.66+mi_blob(x,y,0.15,0.11,0.28,0.40)*0.24;
 p=(1.0-mi_sm((e-0.47)/0.18))*0.96+mi_blob(x,y,0.86,0.52,0.29,0.35)*0.31;
 n=0.44*mi_blob(x,y,0.02,0.04,0.16,0.25)+0.42*mi_blob(x,y,0.99,0.31,0.16,0.17)+0.10*mi_G((d-0.40)/0.043);p*=1.0+0.15*mi_da(t,3.5*y-1.0);r*=1.0+0.14*mi_da(t,4.0*x+1.3);n*=1.0+0.20*mi_db(t,x+y);
}
else if(id<6.5){
dx=(x-0.76)*a;dy=y-0.39;x=0.76+(cos(t)*dx+sin(t)*dy)/a;y=0.39-sin(t)*dx+cos(t)*dy;u=(x-0.76)*a;v=y-0.39;h=sqrt(u*u+v*v);angle=atan(v,u);d=h-0.47;z=0.25+0.75*(0.5+0.5*cos(angle-1.8));wa=mi_sm((0.20+cos(angle+0.2))/0.60);
 p=mi_G(d/0.064)*z*(0.66+0.35*wa)+mi_G((d-0.035)/0.20)*0.48;
 r=mi_G((d+0.01)/0.095)*(0.18+0.75*(0.5+0.5*cos(angle-2.4)))*(1.0-0.50*wa);n=0.32*mi_G(d/0.045)*z;n*=1.0+0.14*mi_da(t,6.0*x+3.0*y);
}
else if(id<7.5){
x+=0.044*mi_da(t,6.0*y+3.0*x)+0.016*mi_db(t,x-y*2.0);y+=0.040*mi_da(t,4.0*x-2.0*y)+0.015*mi_db(t,5.0*x);d=x+0.16*sin(y*5.5+0.7)+0.1*mi_s(y*9.0+x*4.0)+mi_warp(x,y);
 e=y+0.17*mi_s(x*5.5+y*4.0);
 f=d-0.68-0.075*sin(e*8.3);p=mi_G(f/0.27)*(0.49+0.52*mi_G((e-0.67)/0.44))+mi_edge(f,0.045,0.18,1.0)*0.21+mi_blob(x,y,0.22,0.89,0.23,0.26)*0.26;
 r=mi_blob(d,e,0.25,0.34,0.28,0.43,0.38)*0.94+mi_blob(d,e,0.93,0.96,0.28,0.29)*0.35+mi_G((f+0.22)/0.115)*mi_G((e-0.08)/0.51)*0.27;
 n=0.24*mi_G((f+0.025)/0.095)*mi_G((e-0.68)/0.37);p*=1.0+0.10*mi_da(t,3.0*x-4.0*y);r*=1.0+0.11*mi_da(t,2.0*x+5.0*y);n*=1.0+0.15*mi_da(t,5.0*x+y);
}
else if(id<8.5){
x+=0.058*mi_da(t,3.1*y-2.8*x);y+=0.030*mi_da(t,3.0*x+2.0*y+1.0);d=y-(0.30+0.30*x+0.065*mi_s(x*4.0));e=y-(0.69-0.21*x+0.055*mi_s(5.0*x));
 r=mi_G(d/0.24)*mi_G((x+0.09)/0.55)*1.1+mi_G((d+0.055)/0.065)*mi_G((x+0.13)/0.46)*0.18;
 p=mi_G(e/0.22)*mi_G((x-1.03)/0.54)*1.16+mi_G((e-0.025)/0.06)*mi_G((x-1.12)/0.45)*0.25;n=0.33*mi_G((e-0.015)/0.10)*mi_G((x-1.0)/0.29);p*=1.0+0.15*mi_da(t,4.0*x-1.8);r*=1.0+0.14*mi_da(t,4.0*x+0.9);n*=1.0+0.18*mi_da(t,3.0*x+4.0*y);
}
else if(id<9.5){
y+=0.032*mi_da(t,8.0*x+3.0*y)+0.018*mi_db(t,5.0*x-y);x+=0.022*mi_da(t,3.0*y+2.0*x);d=y-(0.14+0.09*sin(x*5.4)+0.045*sin(x*10.1+1.3));e=y-(0.95-0.17*sin(x*4.4-1.1)-0.04*sin(x*10.1));
 p=mi_G((e+0.02)/0.16)*(0.66+0.33*mi_G((x-0.8)/0.37))+0.29*mi_G((e+0.06)/0.24);
 r=mi_G((d-0.012)/0.16)*(0.59+0.28*mi_G((x-0.21)/0.27))+0.23*mi_G((d-0.05)/0.21);
 n=0.30*mi_G((e-0.027)/0.065)*mi_G((x-0.7)/0.39);p*=1.0+0.11*mi_da(t,5.0*x+1.8);r*=1.0+0.1*mi_da(t,5.0*x-0.5);n*=1.0+0.18*mi_db(t,4.0*x);
}
else if(id<10.5){
y+=0.049*mi_da(t,3.4*x-2.0*y)+0.017*mi_db(t,4.3*x);x+=0.025*mi_da(t,3.0*y+x);d=y-(0.055+0.22*mi_G((x-0.5)/0.53)+0.085*mi_s(3.0*x+2.0));p=mi_G((d-0.11)/0.28)*mi_G((x-0.83)/0.48)*0.73;
 r=mi_G((d+0.09)/0.24)*(0.56+0.48*mi_G((x-0.34)/0.42));n=0.47*mi_G((d+0.065)/0.12)*mi_G((x-0.35)/0.39);p*=1.0+0.13*mi_da(t,2.7*x+0.8);r*=1.0+0.13*mi_da(t,3.7*x-1.6);n*=1.0+0.17*mi_da(t,3.0*x);
}
else if(id<11.5){
x+=0.037*mi_da(t,5.0*y-3.0*x)+0.014*mi_db(t,5.0*x+y);y+=0.046*mi_da(t,4.0*x+3.0*y);d=y-(-0.08+0.87*x+0.30*x*x+0.05*mi_s(x*7.0));e=y-(-0.45+1.02*x+0.32*x*x);
 p=mi_edge(d,0.022,0.13,-1.0)*(0.56+0.37*mi_G((x-0.32)/0.38))+mi_edge(e,0.024,0.16,1.0)*0.72;r=mi_edge(d-0.065,0.022,0.087,-1.0)*(0.13+0.63*mi_G((x-0.85)/0.33))+mi_blob(x,y,0.79,0.99,0.25,0.28)*0.3;n=0.29*(mi_G(d/0.031)+mi_G(e/0.027));p*=1.0+0.14*mi_da(t,6.0*y);r*=1.0+0.14*mi_da(t,6.0*y+2.0);n*=1.0+0.17*mi_da(t,7.0*x-3.0*y);
}
else if(id<12.5){
y+=0.040*mi_da(t,7.5*x+0.3)+0.013*mi_db(t,9.4*x);x+=0.018*mi_da(t,4.0*y);d=y-(0.30+0.13*sin(4.0*x-1.1)-0.19*mi_sm((x-0.64)/0.40));e=d-0.035;
 p=mi_edge(d,0.018,0.16,1.0)*(0.76+0.18*mi_s(3.0*x))+mi_G((d-0.09)/0.21)*0.38;r=mi_edge(e,0.027,0.13,-1.0)*mi_G((x-0.76)/0.45)*0.79;n=0.27*mi_G(d/0.035);p*=1.0+0.13*mi_da(t,8.0*x+0.1);r*=1.0+0.16*mi_da(t,7.0*x+1.2);n*=1.0+0.19*mi_da(t,9.0*x);
}
else if(id<13.5){
dx=x-0.71;dy=y-0.23;scale=1.0+0.095*mi_da(t,0.8);x=0.71+dx*scale+0.028*mi_da(t,0.0);y=0.23+dy*scale+0.038*mi_da(t,1.57079632679);u=(x-0.71)*a;v=y-0.23;h=sqrt(u*u+v*v);z=atan(v,u);r=mi_G(h/0.30)*1.02;p=mi_G(h/0.51)*0.62+mi_G((h-0.28-0.042*cos(z*3.0))/0.13)*0.35;n=mi_G(h/0.17)*0.65;p*=1.0+0.13*mi_da(t,4.0*x);r*=1.0+0.10*mi_da(t,5.0*y);n*=1.0+0.16*mi_da(t,0.0);
}
else if(id<14.5){
x+=0.040*mi_da(t,3.0*x+6.0*y)+0.022*mi_db(t,7.0*y);y+=0.039*mi_da(t,4.0*x-3.0*y);u=(x-0.21)*a;v=y-0.87;h=sqrt(u*u+v*v);angle=atan(v,u);
 d=h-0.71-0.095*mi_s(angle*4.0)*mi_sm(h/0.35);z=mi_sm((y-0.11)/0.70);
 p=mi_G(d/0.20)*mi_sm((0.7+cos(angle+0.34))/0.9)*(0.65+0.2*z)+mi_blob(x,y,0.07,0.78,0.25,0.25)*0.20;
 r=mi_G((d+0.12)/0.24)*mi_G((x-0.75)/0.51)*1.07;
 n=0.39*mi_G((d+0.03)/0.095)*mi_G((x-0.58)/0.40);p*=1.0+0.13*mi_da(t,6.0*y+0.7);r*=1.0+0.13*mi_da(t,4.0*x+2.0);n*=1.0+0.18*mi_da(t,6.0*x+y);
}
else if(id<15.5){
dx=(x-0.65)*a;dy=y-0.40;rot=0.13*mi_da(t,0.6);x=0.65+(cos(rot)*dx+sin(rot)*dy)/a+0.018*mi_da(t,0.0);y=0.40-sin(rot)*dx+cos(rot)*dy+0.022*mi_da(t,1.57079632679);p=mi_ray(x,y,0.65,0.40,3.52,0.034,0.20,0.49)*0.85+mi_ray(x,y,0.65,0.40,4.62,0.031,0.10,0.54)*0.42+mi_ray(x,y,0.65,0.40,1.96,0.04,0.23,0.43)*0.55;
 r=mi_ray(x,y,0.65,0.40,0.31,0.027,0.24,0.57)*0.79+mi_ray(x,y,0.65,0.40,2.65,0.05,0.23,0.48)*0.49+mi_blob(x,y,0.66,0.39,0.13,0.15)*0.55;n=0.30*mi_blob(x,y,0.65,0.40,0.09,0.11);p*=1.0+0.12*mi_da(t,5.0*x+2.0*y);r*=1.0+0.13*mi_da(t,4.0*y+3.0*x);n*=1.0+0.18*mi_da(t,4.0*x+4.0*y);
}
return vec3(p,r,n);
}
vec3 momentumColor(float id,bool light,vec2 uv,float aspect,float phase){
 vec3 P,R,N,D,L;float inkScale=0.68;
if(id<0.5){P=vec3(32.0,207.0,238.0);R=vec3(236.0,36.0,111.0);N=vec3(150.0,107.0,245.0);D=vec3(9.0,19.0,29.0);L=vec3(234.0,248.0,250.0);inkScale=0.77;}
else if(id<1.5){P=vec3(33.0,177.0,154.0);R=vec3(181.0,211.0,76.0);N=vec3(119.0,157.0,242.0);D=vec3(10.0,24.0,25.0);L=vec3(242.0,250.0,237.0);}
else if(id<2.5){P=vec3(61.0,130.0,247.0);R=vec3(247.0,94.0,78.0);N=vec3(143.0,232.0,249.0);D=vec3(15.0,20.0,38.0);L=vec3(238.0,242.0,253.0);inkScale=0.77;}
else if(id<3.5){P=vec3(28.0,200.0,238.0);R=vec3(105.0,87.0,246.0);N=vec3(174.0,237.0,252.0);D=vec3(10.0,15.0,30.0);L=vec3(230.0,244.0,252.0);}
else if(id<4.5){P=vec3(73.0,99.0,249.0);R=vec3(77.0,227.0,226.0);N=vec3(190.0,255.0,247.0);D=vec3(13.0,22.0,31.0);L=vec3(238.0,246.0,250.0);}
else if(id<5.5){P=vec3(187.0,61.0,247.0);R=vec3(245.0,99.0,196.0);N=vec3(110.0,179.0,255.0);D=vec3(23.0,13.0,42.0);L=vec3(249.0,238.0,250.0);}
else if(id<6.5){P=vec3(41.0,131.0,246.0);R=vec3(246.0,72.0,196.0);N=vec3(187.0,179.0,255.0);D=vec3(17.0,15.0,34.0);L=vec3(243.0,239.0,253.0);}
else if(id<7.5){P=vec3(47.0,159.0,166.0);R=vec3(215.0,103.0,124.0);N=vec3(247.0,178.0,138.0);D=vec3(22.0,25.0,33.0);L=vec3(245.0,240.0,242.0);}
else if(id<8.5){P=vec3(39.0,194.0,244.0);R=vec3(244.0,102.0,59.0);N=vec3(174.0,222.0,251.0);D=vec3(13.0,19.0,30.0);L=vec3(242.0,244.0,248.0);}
else if(id<9.5){P=vec3(27.0,185.0,245.0);R=vec3(95.0,172.0,158.0);N=vec3(178.0,232.0,246.0);D=vec3(8.0,22.0,30.0);L=vec3(228.0,246.0,248.0);}
else if(id<10.5){P=vec3(240.0,76.0,43.0);R=vec3(255.0,188.0,77.0);N=vec3(255.0,226.0,141.0);D=vec3(32.0,17.0,26.0);L=vec3(252.0,242.0,226.0);}
else if(id<11.5){P=vec3(93.0,139.0,251.0);R=vec3(211.0,62.0,220.0);N=vec3(150.0,228.0,255.0);D=vec3(18.0,19.0,44.0);L=vec3(239.0,243.0,253.0);}
else if(id<12.5){P=vec3(77.0,216.0,220.0);R=vec3(134.0,84.0,249.0);N=vec3(165.0,229.0,249.0);D=vec3(14.0,24.0,37.0);L=vec3(237.0,247.0,250.0);inkScale=0.77;}
else if(id<13.5){P=vec3(239.0,89.0,41.0);R=vec3(253.0,182.0,72.0);N=vec3(255.0,237.0,168.0);D=vec3(30.0,18.0,20.0);L=vec3(255.0,244.0,225.0);}
else if(id<14.5){P=vec3(25.0,189.0,246.0);R=vec3(167.0,232.0,80.0);N=vec3(173.0,249.0,213.0);D=vec3(11.0,26.0,27.0);L=vec3(236.0,249.0,238.0);}
else if(id<15.5){P=vec3(109.0,179.0,239.0);R=vec3(235.0,83.0,146.0);N=vec3(248.0,222.0,239.0);D=vec3(25.0,18.0,35.0);L=vec3(250.0,238.0,248.0);inkScale=0.77;}
else{P=vec3(100.0);R=P;N=P;D=vec3(16.0);L=vec3(244.0);}
 vec3 c=mi_field(id,uv,clamp(aspect,0.75,2.65),phase),w=vec3(1.0)-exp(-vec3(0.97,0.97,0.90)*c);
 if(light && id==7.0){
   float u=uv.x+0.14*(w.x-w.y),low=smoothstep(0.10,0.82,uv.y);
   vec3 rose=mix(vec3(245.,212.,228.),vec3(251.,230.,224.),low);
   vec3 ice=mix(vec3(207.,233.,248.),vec3(218.,244.,236.),low);
   vec3 sky=mix(vec3(218.,213.,242.),rose,1.-smoothstep(0.,0.58,u));
   sky=mix(sky,ice,smoothstep(0.39,0.97,u));
   return mix(sky,vec3(250.,250.,251.),smoothstep(0.53,1.,uv.y))/255.;
 }
 float spec=1.0-(1.0-w.x)*(1.0-w.y)*(1.0-w.z);vec3 q=(P*w.x+R*w.y+N*w.z)/(w.x+w.y+w.z+0.000001);
 vec3 rgb;
 if(light){float ink=inkScale*spec,base=0.98+0.02*uv.y;rgb=mix(L*base,q,ink);rgb=mix(rgb,vec3(251.0,250.0,252.0),w.z*0.10);}
 else{float g=pow(clamp(spec,0.0,1.0),1.12);rgb=mix(D,q,g)+vec3(205.0,208.0,216.0)*w.z*0.17;}
 return clamp(rgb/255.0,vec3(0.0),vec3(1.0));
}
`;
    return { presets, sample, paint, render, glsl };
})();
/* Neutral material engine. Rasterized geometry is the only shape-dependent input.
   Coordinate system and calibration in logical px at 1774 × 887. No source artwork is embedded. */
let FW = 1774, FH = 887, PL = 470;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), mix = (a, b, t) => a + (b - a) * t;
function sm(a, b, x) { let t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); }
function smoother(a, b, x) { let t = clamp((x - a) / (b - a)); return t * t * t * (10 + t * (-15 + 6 * t)); }
function lut(st, x) { if (x <= st[0][0])
    return st[0][1]; for (let i = 1; i < st.length; i++)
    if (x <= st[i][0])
        return mix(st[i - 1][1], st[i][1], (x - st[i - 1][0]) / (st[i][0] - st[i - 1][0])); return st[st.length - 1][1]; }
function boxX(inp, out, w, h, r) { r = Math.max(0, Math.round(r)); const z = 1 / (2 * r + 1); for (let y = 0; y < h; y++) {
    let row = y * w, S = inp[row] * (r + 1);
    for (let x = 1; x <= r; x++)
        S += inp[row + Math.min(w - 1, x)];
    for (let x = 0; x < w; x++) {
        out[row + x] = S * z;
        S += inp[row + Math.min(w - 1, x + r + 1)] - inp[row + Math.max(0, x - r)];
    }
} }
function boxY(inp, out, w, h, r) { r = Math.max(0, Math.round(r)); const z = 1 / (2 * r + 1), ss = new Float32Array(w); for (let x = 0; x < w; x++)
    ss[x] = inp[x] * (r + 1); for (let y = 1; y <= r; y++)
    for (let x = 0; x < w; x++)
        ss[x] += inp[Math.min(h - 1, y) * w + x]; for (let y = 0; y < h; y++) {
    let add = Math.min(h - 1, y + r + 1) * w, sub = Math.max(0, y - r) * w;
    for (let x = 0; x < w; x++) {
        out[y * w + x] = ss[x] * z;
        ss[x] += inp[add + x] - inp[sub + x];
    }
} }
function gauss(inp, w, h, s) { let a = new Float32Array(inp), b = new Float32Array(a.length); for (let k = 0; k < 3; k++) {
    let r = Math.max(1, Math.round(s - .5 + (k - 1) * .33));
    boxX(a, b, w, h, r);
    boxY(b, a, w, h, r);
} return a; }
function props(mask, w, h, k) {
    const v = new Float32Array(w * h), d = new Float32Array(w * h);
    for (let i = 0; i < d.length; i++) {
        v[i] = mask[i] / 255;
        d[i] = v[i] > .5 ? Math.min(2e4, 2e4 * v[i]) : 0;
    }
    for (let y = 1; y < h; y++)
        for (let x = 1; x < w - 1; x++) {
            let i = y * w + x;
            d[i] = Math.min(d[i], 1 + d[i - w], 1 + d[i - 1], 1.4142 + d[i - w - 1], 1.4142 + d[i - w + 1]);
        }
    for (let y = h - 2; y >= 0; y--)
        for (let x = w - 2; x > 0; x--) {
            let i = y * w + x;
            d[i] = Math.min(d[i], 1 + d[i + w], 1 + d[i + 1], 1.4142 + d[i + w - 1], 1.4142 + d[i + w + 1]);
        }
    return { v, d, medium: gauss(v, w, h, 36 * k), broad: gauss(v, w, h, 60 * k), micro: gauss(v, w, h, 2 * k) };
}
function smoothRow(src, dst, r) { const n = src.length; if (r < .12) {
    dst.set(src);
    return;
} const ir = Math.floor(r), a = r - ir, scale = 1 / (1 + 2 * r); let s = 0; for (let j = 0; j <= ir; j++)
    s += src[j] || 0; for (let i = 0; i < n; i++) {
    dst[i] = (s + a * ((src[i - ir - 1] || 0) + (src[i + ir + 1] || 0))) * scale;
    s += (src[i + ir + 1] || 0) - (src[i - ir] || 0);
} }
function gaussianRow(a, b, r) { for (let p = 0; p < 3; p++) {
    smoothRow(a, b, Math.max(0, r - .5));
    [a, b] = [b, a];
} return a; }
const coreStops = [[0, .165], [.1, .238], [.24, .25], [.4, .35], [.6, .46], [.8, .585], [.93, .703], [1, .80]];
const sharp = [[360, 1], [443, 1], [452, .92], [459, .64], [465, .24], [470, 0], [495, 0]];
const sigma = [[370, 1], [435, 1.45], [454, 1.8], [465, 4.4], [475, 8], [480, 11.3], [490, 26], [505, 36], [520, 41], [550, 50], [580, 57], [600, 65], [640, 82], [695, 102], [760, 130], [850, 160]];
const energy = [[355, .54], [420, .66], [445, .73], [463, .78], [480, .806], [490, .92], [505, 1.00], [520, 1.02], [550, 1.04], [580, 1.00], [600, .97], [620, .88], [650, .70], [680, .49], [700, .33], [730, .19], [760, .09], [782, .04], [837, 0]];
function renderMaps(mask, opt = {}) {
    const W = FW, H = FH, P = PL, map0 = new Uint8Array(W * H * 4), map1 = new Uint8Array(W * H * 4);
    let xmin = W, ymin = P, xmax = 0;
    for (let y = 0; y <= P; y++)
        for (let x = 0; x < W; x++)
            if (mask[y * W + x] > 32) {
                xmin = Math.min(x, xmin);
                xmax = Math.max(x, xmax);
                ymin = Math.min(ymin, y);
            }
    if (xmax < xmin)
        return { map0, map1, scale: 1 };
    const scale = (P - ymin) / 314;
    if (scale < .03)
        return { map0, map1, scale: 1 };
    const ox = Math.max(0, Math.floor(xmin - 160 * scale)), w = Math.min(W, Math.ceil(xmax + 162 * scale)) - ox, oy = Math.max(0, Math.floor(ymin - 130 * scale)), h = Math.min(H - oy, Math.ceil(P + 148 * scale) - oy), p = P - oy;
    const bytes = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
        let sy = y + oy;
        let q = sy <= P - 1 ? sy : 2 * P - 1 - sy;
        if (q < 0)
            continue;
        bytes.set(mask.subarray(q * W + ox, q * W + ox + w), y * w);
    }
    const { v, d, medium, broad, micro } = props(bytes, w, h, scale);
    const rows = Math.min(H, Math.ceil(P + (840 - 470) * scale)), foot = new Float32Array(W);
    // Only near-ground ink connected to real contacts can produce a caustic.
    const band = Math.max(3, Math.round(10 * scale)), stack = new Int32Array(band * W), seen = new Uint8Array(band * W);
    let tail = 0;
    for (let x = xmin; x <= xmax; x++)
        if (mask[(P - 1) * W + x] > 24) {
            seen[x] = 1;
            stack[tail++] = x;
        }
    for (let ii = 0; ii < tail; ii++) {
        let j = stack[ii], cx = j % W, cy = (j - cx) / W;
        for (let by = Math.max(0, cy - 1); by <= Math.min(band - 1, cy + 1); by++)
            for (let bx = Math.max(0, cx - 1); bx <= Math.min(W - 1, cx + 1); bx++) {
                let jj = by * W + bx;
                if (!seen[jj] && mask[(P - 1 - by) * W + bx] > 24) {
                    seen[jj] = 1;
                    stack[tail++] = jj;
                }
            }
    }
    for (let x = xmin; x <= xmax; x++) {
        let f = 0;
        for (let j = 0; j < band; j++)
            if (seen[j * W + x])
                f += mask[(P - 1 - j) * W + x] / 255;
        foot[x] = f / band;
    }
    // Measure sideways distance from the real connected feet in the common mirror plane.
    const outsideFoot = new Float32Array(W);
    let prev = -1e6;
    for (let x = 0; x < W; x++) {
        if (mask[(P - 1) * W + x] > 24)
            prev = x;
        outsideFoot[x] = x - prev;
    }
    prev = 1e6;
    for (let x = W - 1; x >= 0; x--) {
        if (mask[(P - 1) * W + x] > 24)
            prev = x;
        outsideFoot[x] = Math.max(0, Math.min(outsideFoot[x], prev - x) - .5);
    }
    const cBlur = new Float32Array(W), cTemp = new Float32Array(W), cRes = new Float32Array(W);
    const inside = new Float32Array(W), temp = new Float32Array(W), term = new Float32Array(W);
    // Separate glyphs do not direct their contact glow into each other's open-air gaps.
    const gap = new Float32Array(W);
    let last = -1;
    for (let x = xmin; x <= xmax; x++) {
        let solid = false;
        for (let yy = 0; yy < p; yy += 2) {
            if (v[yy * w + x - ox] > .25) {
                solid = true;
                break;
            }
        }
        if (solid) {
            if (last >= 0 && x - last > 8 * scale) {
                let span = x - last;
                for (let xi = last + 1; xi < x; xi++) {
                    let t = (xi - last) / span;
                    gap[xi] = Math.sin(Math.PI * t) ** 1.45 * sm(8 * scale, 55 * scale, span);
                }
            }
            last = x;
        }
    }
    const tx = Math.round(42 * scale), ty = Math.round(32 * scale), off = Math.max(1, Math.round(2 * scale)), kn = 1 / scale;
    const my = (x, y) => Math.max(0, Math.min(h - 1, y)) * w + Math.max(0, Math.min(w - 1, x));
    const refl = opt.reflection !== false;
    const photo = !!opt.photo;
    for (let Y = ymin - 1; Y < rows; Y++) {
        let rn = 156 + (Y - ymin) * kn, u = (rn - 156) / 314, rc = Math.max(0, Y - P), y = Y - oy, ss = lut(sigma, rn) * scale, mat = lut(coreStops, u), focus = 1 - smoother(440, 470, rn), ambientPower = lut(energy, rn), body = Y < P;
        if (rn >= 368 && (body || refl)) {
            let depth = rn - 470;
            let sr = lut([[-70, .7], [-26, 1.0], [-15, 1.9], [-5, 3.2], [0, 3.6], [20, 7.6], [55, 24], [80, 31], [110, 37], [150, 46], [190, 52], [235, 54], [280, 62], [325, 71], [370, 85]], depth) * scale;
            let sg = lut([[-70, 18], [0, 30], [20, 37], [55, 90], [80, 99], [110, 93], [150, 100], [190, 106], [235, 129], [280, 175], [325, 205], [370, 240]], depth) * scale;
            sg *= 1.10;
            let kr = lut([[-70, .94], [-26, 1.11], [-9, 1.25], [0, 1.46], [20, 1.38], [55, 1.75], [80, 1.47], [110, 1.13], [150, .52], [190, .23], [235, .15], [280, .17], [325, .13], [370, .08]], depth);
            let kc = lut([[-70, 0], [-26, .12], [-9, .30], [0, .56], [20, .79], [55, .47], [80, .66], [110, .84], [150, 1.11], [190, .92], [235, .53], [280, .14], [325, .03], [370, .015]], depth);
            kc *= 1.14;
            inside.fill(0);
            // Near field uses the same reflected source on both sides of P, up to a subpixel.
            // It follows slanted stems; no sudden foot-box widening when y crosses P.
            let sy = body ? Y : Math.max(0, P - 1 - rc), near = 1 - smoother(15, 37, -depth);
            // This blur equals across the plane and grows continuously outward.
            let spread = Math.max(0, (Math.abs((Y + .5) - P) - 8)) * .24;
            const weights = [.016, .037, .074, .121, .162, .180, .162, .121, .074, .037, .016];
            for (let x = xmin; x <= xmax; x++) {
                let rv = 0;
                if (body && near < .000001) {
                    inside[x] = foot[x];
                    continue;
                }
                for (let n = -5; n <= 5; n++) {
                    let ry = sy + n * spread * .42;
                    if (ry >= P - .5)
                        ry = 2 * P - 1 - ry;
                    let r0 = Math.floor(ry), t = ry - r0, r1 = Math.min(P - 1, r0 + 1);
                    if (r0 >= 0)
                        rv += weights[n + 5] * mix(mask[r0 * W + x], mask[r1 * W + x], t) / 255;
                }
                inside[x] = body ? mix(foot[x], rv, near) : rv;
            }
            cBlur.set(foot);
            let a = gaussianRow(inside, temp, sr), b = gaussianRow(cBlur, cTemp, sg);
            // Angular falloff for the broad near-field: distances along the foot normal carry
            // most of the energy. Oblique rays have a Gaussian falloff, not a linear wedge.
            // Away from the contact region the previously calibrated distant fog is untouched.
            let pos = Math.max(0, depth), waist = (12 + .46 * pos * pos / (pos + 12)) * scale;
            const far = smoother(19, 68, depth), end = 1 - sm(285, 370, depth), open = sm(-20, 55, depth);
            for (let x = 0; x < W; x++) {
                let theta = outsideFoot[x] / waist, flare = mix(Math.exp(-.5 * theta * theta), 1, far);
                term[x] = (1 - Math.exp(-(kr * a[x] + kc * b[x] * flare) * (1 - .43 * gap[x] * open))) * end;
            }
        }
        else
            term.fill(0);
        let darkTune = 1;
        for (let X = 0; X < W; X++) {
            let i = (Y * W + X) * 4, a = 0, nx = 0, ny = 0, down = 0, ex = 0;
            let sca = term[X];
            if (body && X >= ox && X < ox + w && y >= 0 && y < h) {
                let x = X - ox, j = y * w + x, m = v[j];
                if (m > 0) {
                    let dist = Math.max(0, (d[j] - .48) * kn);
                    nx = micro[my(x - off, y)] - micro[my(x + off, y)];
                    ny = micro[my(x, y - off)] - micro[my(x, y + off)];
                    let den = Math.hypot(nx, ny);
                    if (den > .00001) {
                        nx /= den;
                        ny /= den;
                    }
                    else {
                        nx = ny = 0;
                    }
                    down = Math.max(0, medium[my(x, y - ty)] - medium[my(x, y + ty)]);
                    let left = Math.max(0, broad[my(x + tx, y)] - broad[my(x - tx, y)]), rim = Math.exp(-dist / 1.3) * (.049 * nx + .13 * ny) + Math.exp(-dist / 7) * (.168 - .007 * nx - .036 * ny) + Math.exp(-dist / 32) * (.109 + .018 * nx - .062 * ny);
                    let axial = 0.30 * sm(.44, .94, u) * Math.exp(-Math.pow(dist / 3.2, 1.45));
                    a = clamp(mat + .168 * down + .35 * left + rim + axial, 0, .987) * m;
                    ex = Math.exp(-dist / 10);
                }
            }
            // Replace the old binary in/out foot test by a smooth contact affinity. Floating
            // strokes still retain their complete surface; only a local foot can dissolve.
            let softDistance = outsideFoot[X] / (8 * scale + .0001), affinity = Math.exp(-.5 * softDistance * softDistance);
            let bodyFocus = 1 - (1 - focus) * affinity;
            let alpha = body ? clamp(a * bodyFocus + sca * (1 - focus), 0, .99) : sca;
            if (alpha < .00015) {
                continue;
            }
            const soft = body ? bodyFocus : 0;
            const ground = .102 * sm(428, 560, rn) * (1 - sm(728, 843, rn)) * Math.sqrt(sca);
            map0[i] = Math.round(alpha * 255);
            map0[i + 1] = Math.round(clamp(sca) * 255);
            map0[i + 2] = Math.round(soft * 255);
            map0[i + 3] = Math.round(ex * 255);
            map1[i] = Math.round((nx * .5 + .5) * 255);
            map1[i + 1] = Math.round((ny * .5 + .5) * 255);
            map1[i + 2] = Math.round(clamp(ground / .102) * 255);
        }
    }
    return { map0, map1, scale };
}
/* Approved Momentum polygon; the actual chat slot determines its pixel scale and
   common contact plane. No baked-in glow, colour, texture or background asset. */
function makeMaps(job) {
    const { id, theme, width, height, cx, plane, bodyHeight, pure } = job;
    if (pure)
        return { map0: new Uint8Array(4), map1: new Uint8Array(4), scale: 1 };
    FW = width;
    FH = height;
    PL = Math.max(3, Math.min(height - 1, Math.round(plane)));
    const scale = Math.max(1, bodyHeight) / 41, ox = cx - 30 * scale, oy = PL - 51 * scale;
    const polygons = [[[3, 51], [12, 11], [22, 11], [32, 29], [26, 37], [17, 24], [11, 51]], [[27, 42], [43, 18], [35, 18], [37, 10], [57, 10], [53, 31], [46, 31], [47, 25], [34, 44]], [[44, 37], [52, 33], [48, 51], [40, 51]]];
    const inside = (x, y, p) => { let v = false; for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
        let a = p[i], b = p[j];
        if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0])
            v = !v;
    } return v; };
    const mask = new Uint8Array(FW * FH);
    for (let Y = Math.max(0, Math.floor(oy + 10 * scale)); Y < PL; Y++) {
        for (let X = Math.max(0, Math.floor(ox + 3 * scale)); X < Math.min(FW, Math.ceil(ox + 57 * scale)); X++) {
            let m = 0;
            for (let i = 0; i < 4; i++)
                for (let j = 0; j < 4; j++) {
                    let x = (X + (i + .5) / 4 - ox) / scale, y = (Y + (j + .5) / 4 - oy) / scale;
                    if (polygons.some(p => inside(x, y, p)))
                        m++;
                }
            mask[Y * FW + X] = Math.round(m * 255 / 16);
        }
    }
    return renderMaps(mask, { reflection: true });
}
/* Two-pass WebGL: paint the dynamic optical field; sample that same live FBO through
   the Frost Studio 2.1 material's geometry-only coefficient maps. No colour asset. */
export function createMotionStage(canvas, A = fields) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    if (!gl)
        throw new Error('WebGL不可用');
    const VS = 'attribute vec2 position;varying vec2 vUV;void main(){gl_Position=vec4(position,0.0,1.0);vUV=position*.5+.5;}';
    const FS = 'precision highp float;varying vec2 vUV;';
    const BG = FS + 'uniform float uId,uPhase,uAspect;uniform bool uLight;\n' + A.glsl + '\nvoid main(){vec2 uv=vec2(vUV.x,1.-vUV.y);gl_FragColor=vec4(momentumColor(uId,uLight,uv,uAspect,uPhase),1.);}';
    const MAT = FS + `
 uniform sampler2D bgTex,mat0,mat1;uniform vec2 size;uniform float scale;uniform bool pure;
 vec3 surface(vec2 uv){return texture2D(bgTex,clamp(uv,0.,1.)).rgb;}
 void main(){
  vec3 b=surface(vUV);
  if(pure){gl_FragColor=vec4(b,1.);return;}
  vec2 at=vec2(vUV.x,1.-vUV.y);
  vec4 m=texture2D(mat0,at);
  if(m.r<.001){gl_FragColor=vec4(b,1.);return;}
  vec3 n=texture2D(mat1,at).rgb;
  float alpha=m.r,soft=m.b,ex=m.a;
  float l=dot(b,vec3(.2126,.7152,.0722));
  float ev=.43+.57*smoothstep(16./255.,175./255.,l);
  float inner=smoothstep(218./255.,250./255.,l)*10./255.*soft*(1.-ex);
  vec2 normal=(n.rg*2.-1.)*vec2(1.,-1.);
  float ref=min(.44,.23+.23*ex)*soft;
  if(ref>.0001){
   vec2 pos=vUV+normal*7.*scale/size;
   vec2 blur=vec2(max(1.,4.*scale))/size;
   vec3 refr=(2.*surface(pos)+surface(pos+vec2(blur.x,0.))+surface(pos-vec2(blur.x,0.))+surface(pos+vec2(0.,blur.y))+surface(pos-vec2(0.,blur.y)))/6.;
   b=mix(b,refr,ref);
  }
  vec3 result=mix(b,vec3(253./255.-inner),alpha*ev);
  if(n.b>.0001){
   vec3 delta=surface(vec2(vUV.x,.1))-surface(vec2(vUV.x,.87));
   result+=n.b*.102*(delta-vec3(dot(delta,vec3(1./3.))))*ev;
  }
  gl_FragColor=vec4(clamp(result,0.,1.),1.);
 }`;
    function shader(type, src) { let s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        const e = gl.getShaderInfoLog(s);
        gl.deleteShader(s);
        throw Error(e);
    } return s; }
    function program(src) { const p = gl.createProgram(), v = shader(gl.VERTEX_SHADER, VS), f = shader(gl.FRAGMENT_SHADER, src); gl.attachShader(p, v); gl.attachShader(p, f); gl.bindAttribLocation(p, 0, 'position'); gl.linkProgram(p); gl.deleteShader(v); gl.deleteShader(f); if (!gl.getProgramParameter(p, gl.LINK_STATUS))
        throw Error(gl.getProgramInfoLog(p)); return p; }
    const back = program(BG), composite = program(MAT);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const frame = gl.createFramebuffer(), source = gl.createTexture(), map0 = gl.createTexture(), map1 = gl.createTexture();
    function setupTex(tex, filter, w, h, data) { gl.bindTexture(gl.TEXTURE_2D, tex); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data); }
    const ub = Object.fromEntries(['uId', 'uPhase', 'uAspect', 'uLight'].map(k => [k, gl.getUniformLocation(back, k)])), um = Object.fromEntries(['bgTex', 'mat0', 'mat1', 'size', 'scale', 'pure'].map(k => [k, gl.getUniformLocation(composite, k)]));
    let W = 0, H = 0, mkey = '', mapScale = 1, j = null;
    gl.disable(gl.BLEND);
    gl.disable(gl.DITHER);
    function configure(job) {
        j = job;
        if (W !== job.width || H !== job.height) {
            W = canvas.width = job.width;
            H = canvas.height = job.height;
            gl.activeTexture(gl.TEXTURE0);
            setupTex(source, gl.LINEAR, W, H, null);
            gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, source, 0);
            if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
                throw Error('背景帧缓存不可用');
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        }
        let key = [W, H, job.cx, job.plane, job.bodyHeight, job.pure].join('|');
        if (mkey !== key) {
            let m = makeMaps(job), pw = job.pure ? 1 : W, ph = job.pure ? 1 : H;
            gl.activeTexture(gl.TEXTURE1);
            setupTex(map0, gl.NEAREST, pw, ph, m.map0);
            gl.activeTexture(gl.TEXTURE2);
            setupTex(map1, gl.NEAREST, pw, ph, m.map1);
            mapScale = m.scale;
            mkey = key;
        }
        gl.viewport(0, 0, W, H);
    }
    function paint(phase) {
        if (!j || gl.isContextLost())
            return false;
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
        gl.useProgram(back);
        gl.uniform1f(ub.uId, A.presets.findIndex(p => p.id === j.id));
        gl.uniform1i(ub.uLight, j.theme === 'light' ? 1 : 0);
        gl.uniform1f(ub.uAspect, Math.min(2.65, Math.max(.75, W / H)));
        gl.uniform1f(ub.uPhase, phase);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.useProgram(composite);
        for (let [i, t, u] of [[0, source, um.bgTex], [1, map0, um.mat0], [2, map1, um.mat1]]) {
            gl.activeTexture(gl.TEXTURE0 + i);
            gl.bindTexture(gl.TEXTURE_2D, t);
            gl.uniform1i(u, i);
        }
        gl.uniform2f(um.size, W, H);
        gl.uniform1f(um.scale, mapScale);
        gl.uniform1i(um.pure, j.pure ? 1 : 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return true;
    }
    function destroy() { [source, map0, map1].forEach(t => gl.deleteTexture(t)); gl.deleteFramebuffer(frame); gl.deleteBuffer(buf); gl.deleteProgram(back); gl.deleteProgram(composite); }
    return { configure, paint, destroy, gl, source: BG, material: MAT };
}
/* Software fallback uses the same phase and sampled background. Geometry maps cached
   independent of colour; CPU colour and material only at 300px and <=12fps. */
export function createCPUComposer(A = fields) {
    let key = '', maps;
    return function compose(job) {
        const { id, theme, width: W, height: H, phase, pure } = job, b = A.render(id, W, H, theme, phase).data, o = new Uint8ClampedArray(b);
        if (pure)
            return o;
        const k = [W, H, job.cx, job.plane, job.bodyHeight, pure].join('|');
        if (k !== key) {
            maps = makeMaps(job);
            key = k;
        }
        const { map0: m, map1: n, scale } = maps, c = (z, a, b) => Math.max(a, Math.min(b, z)), s = (a, b, x) => { let t = c((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }, mx = (a, b, t) => a + (b - a) * t;
        for (let y = 0, i = 0; y < H; y++)
            for (let x = 0; x < W; x++, i += 4) {
                let alpha = m[i] / 255;
                if (alpha === 0)
                    continue;
                const soft = m[i + 2] / 255, ex = m[i + 3] / 255, l = .2126 * b[i] + .7152 * b[i + 1] + .0722 * b[i + 2], ev = .43 + .57 * s(16, 175, l), inner = s(218, 250, l) * 10 * soft * (1 - ex), ref = Math.min(.44, .23 + .23 * ex) * soft, X = c(Math.round(x + (n[i] / 255 * 2 - 1) * 7 * scale), 1, W - 2), Y = c(Math.round(y + (n[i + 1] / 255 * 2 - 1) * 7 * scale), 1, H - 2), d = Math.max(1, Math.round(4 * scale)), q = (Y * W + X) * 4, p1 = (Y * W + c(X - d, 0, W - 1)) * 4, p2 = (Y * W + c(X + d, 0, W - 1)) * 4, p3 = (c(Y - d, 0, H - 1) * W + X) * 4, p4 = (c(Y + d, 0, H - 1) * W + X) * 4, top = (Math.round(.13 * H) * W + x) * 4, bot = (Math.round(.9 * H) * W + x) * 4, k = n[i + 2] / 255 * .102 * ev, mid = (b[bot] - b[top] + b[bot + 1] - b[top + 1] + b[bot + 2] - b[top + 2]) / 3;
                for (let c = 0; c < 3; c++)
                    o[i + c] = mx(mx(b[i + c], (2 * b[q + c] + b[p1 + c] + b[p2 + c] + b[p3 + c] + b[p4 + c]) / 6, ref), 253 - inner, alpha * ev) + k * (b[bot + c] - b[top + c] - mid);
            }
        return o;
    };
}
