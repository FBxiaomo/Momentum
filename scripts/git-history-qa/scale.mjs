// Reproducible, offline. Only initializes NEW disposable Git directories.
import { build } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import electron from 'electron';
import { performance } from 'node:perf_hooks';
const root = path.resolve(import.meta.dirname, '../..'), dir = process.argv[2] === 'new' ? fs.mkdtempSync(path.join(os.tmpdir(), 'momentum-scale-')) : path.resolve(process.argv[2]), label = process.argv[3] || 'before', bundle = path.join(dir, label);
fs.mkdirSync(bundle, { recursive: true });
console.log('RUN_DIR=' + dir);
const git = (repo, args, input) => { const x = spawnSync('git', args, { cwd: repo, input, encoding: 'utf8', windowsHide: true, maxBuffer: 16 * 1024 * 1024 }); if (x.status !== 0)
    throw Error(args + ' ' + x.stderr); return x.stdout.trim(); };
const refs = n => 'feature/ui-inspector-' + String(n).padStart(3, '0') + (n % 19 === 0 ? '-wide-layout-branch-name-really-long-for-a-narrow-viewport' : '');
function fixture(n) {
    const repo = path.join(dir, 'repo-' + n), meta = path.join(dir, 'repo-' + n + '.json');
    if (fs.existsSync(meta))
        return JSON.parse(fs.readFileSync(meta, 'utf8'));
    fs.mkdirSync(repo);
    const t = performance.now();
    git(repo, ['init', '-q', '-b', 'main']);
    const base = n === 100 ? 2000 : 5000, lines = ['blob', 'mark :1', 'data 1', 'x'];
    let mark = 1, epoch = 1700000000;
    const add = (ref, subject, parent, body = [], merge) => { mark++; lines.push('commit refs/heads/' + ref, 'mark :' + mark, 'committer Fixture <qa@example.invalid> ' + (++epoch) + ' +0000', 'data ' + Buffer.byteLength(subject), subject); if (parent)
        lines.push('from :' + parent); if (merge)
        lines.push('merge :' + merge); lines.push(...body, ''); return mark; };
    let main = add('main', 'Initialize large history', 0, ['M 100644 :1 README.md']);
    for (let i = 1; i < base; i++)
        main = add('main', 'History checkpoint ' + i, main);
    let side;
    for (let i = 1; i < n; i++) {
        const x = add(refs(i), 'Branch ' + i + ' — inspect independent tip', Math.max(2, main - 3 - i * 3), ['M 100644 :1 branches/fixture-' + i + '.txt']);
        if (i === 1)
            side = x;
    }
    add('main', 'Merge UI inspection and update 1200 files', main, Array.from({ length: 1200 }, (_, i) => 'M 100644 :1 batch/item-' + String(i).padStart(4, '0') + '.txt'), side);
    git(repo, ['fast-import', '--quiet', '--date-format=raw'], lines.join('\n') + '\ndone\n');
    git(repo, ['read-tree', 'HEAD']);
    git(repo, ['checkout-index', '-a']);
    for (let i = 1; i <= 2; i++)
        git(repo, ['worktree', 'add', '-q', '--detach', '--no-checkout', path.join(dir, 'view-' + n + '-' + i), 'HEAD']);
    const heads = git(repo, ['for-each-ref', '--format=%(objectname)', 'refs/heads']).split('\n');
    const m = { repo, branches: heads.length, distinctTips: new Set(heads).size, commits: +git(repo, ['rev-list', '--all', '--count']), changedPaths: git(repo, ['diff', '--name-only', 'HEAD^1', 'HEAD']).split('\n').length, gitObjects: git(repo, ['count-objects', '-v']), fixtureMs: Math.round(performance.now() - t), oldTip: git(repo, ['rev-parse', refs(1)]), oldName: refs(1) };
    if (m.branches !== n || m.distinctTips !== n)
        throw Error(JSON.stringify(m));
    fs.writeFileSync(meta, JSON.stringify(m, null, 2));
    return m;
}
const r = path.join(root, 'app'), common = { bundle: true, absWorkingDir: root, logLevel: 'warning' };
if (process.argv[4]) {
    for (const name of ['history-ipc.cjs', 'preload.cjs', 'preview.js', 'preview.css', 'index.html'])
        fs.copyFileSync(path.join(process.argv[4], name), path.join(bundle, name));
}
else {
    await build({ ...common, entryPoints: [path.join(import.meta.dirname, 'read-api.ts')], outfile: path.join(bundle, 'history-ipc.cjs'), platform: 'node', format: 'cjs', external: ['electron'] });
    await build({ ...common, entryPoints: [path.join(r, 'preload/index.ts')], outfile: path.join(bundle, 'preload.cjs'), platform: 'node', format: 'cjs', external: ['electron'] });
    await build({ ...common, entryPoints: [path.join(import.meta.dirname, 'preview.tsx')], outfile: path.join(bundle, 'preview.js'), platform: 'browser', format: 'iife', jsx: 'automatic', alias: { '@shared': path.join(r, 'shared') }, define: { 'process.env.NODE_ENV': '"production"' } });
    fs.copyFileSync(path.join(import.meta.dirname, 'scale-entry.html'), path.join(bundle, 'index.html'));
}
if (process.env.GH_QA_BUILD_ONLY === '1') process.exit(0);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
for (const n of [100, 200]) {
    const m = fixture(n);
    console.log(JSON.stringify(m));
    const p = spawnSync(electron, [path.join(import.meta.dirname, 'scale-host.cjs'), dir, label, '' + n], { env, windowsHide: true, stdio: 'inherit', timeout: 150000 });
    if (p.status !== 0)
        throw Error('Electron scale ' + n + ' failed ' + p.error);
}
