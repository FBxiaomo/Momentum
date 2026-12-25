// One CSV-friendly summary for comparable runs; exact samples remain in *-raw.json.
import fs from 'node:fs';
import path from 'node:path';
const dir = process.argv[2];
if (!dir)
    throw Error('Pass the temporary run directory');
const q = (xs, p) => { xs = xs.filter(Number.isFinite).sort((a, b) => a - b); if (!xs.length)
    return null; return +xs[Math.max(0, Math.ceil(xs.length * p) - 1)].toFixed(1); };
for (const size of [100, 200])
    for (const version of ['before', 'after']) {
        const f = path.join(dir, version, size + '-raw.json');
        if (!fs.existsSync(f))
            continue;
        const raw = JSON.parse(fs.readFileSync(f)), s = raw.stats, m = k => q(s.map(x => x[k]), .5);
        const frames = s.flatMap(x => x.frameMs.filter((v, i) => i % 10 !== 0));
        const pages = s.flatMap(x => x.pageMs), z = s.flatMap(x => x.zoomNextFrameMs);
        console.log(JSON.stringify({ size, version, openP50: m('openMs'), openRange: s.map(x => +x.openMs.toFixed(1)), pageP50: q(pages, .5), pageP95: q(pages, .95), pageN: pages.length, ipcBytes: s[0].historyBytes, initial: s[0].initial, deep: s[0].deep, firstPageIntervalsP95: q(s.flatMap(x => x.firstFrames?.intervals || []), .95), firstPageIntervalN: s.flatMap(x => x.firstFrames?.intervals || []).length, firstPageZoomP95: q(s.flatMap(x => x.firstFrames?.zoom || []), .95), firstPageLongTasks: s.map(x => x.firstFrames?.long.length), detailCallsToPage8: s.map(x => x.detailCallsToPage8), targetRank: raw.fixture.targetHistoryRank, nFrames: frames.length, p95Interval: q(frames, .95), intervalsOver50ms: frames.filter(x => x > 50).length, p95ZoomNextFrame: q(z, .95), nZoom: z.length, longTaskCount: s.map(x => x.longTasks.length), beyond: s.every(x => x.beyond), branchLocated: s.every(x => x.branchLocated), branchSelectMs: m('selectedMs'), narrowOverflow: s.some(x => x.narrowOverflow), errors: raw.errors, environment: raw.environment }));
    }
