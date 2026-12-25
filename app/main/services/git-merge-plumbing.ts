import { execFile } from 'node:child_process';
import path from 'node:path';
import { sanitizeInheritedEnvironment } from './permission/env-sanitizer';
import { access, realpath } from 'node:fs/promises';
import { listHistoryWorkspaces } from './history-workspaces';
import type { MergePreview } from '../../shared/git-merge';
export const OID = /^(?:[a-f\d]{40}|[a-f\d]{64})$/;
export const MAX_TEXT = 256 * 1024;
const MAX_BUFFER = 12 * 1024 * 1024;
export function fault(code: string): never { throw Error('MERGE_' + code); }
export function checkName(name: unknown): asserts name is string {
    if (typeof name !== 'string' || !name.length || name.length > 250 || name.startsWith('-') || name.startsWith('refs/') || /[\x00-\x20\x7f~^:?*[\\]/.test(name) || name.includes('..') || name.includes('@{'))
        fault('INVALID_BRANCH');
}
export const sameDir = (a: string, b: string) => path.relative(a, b) === '';
export interface RunOptions {
    ok?: number[];
    input?: Buffer | string;
    index?: string;
    limit?: number;
}
export async function run(cwd: string, git: string, args: string[], opts: RunOptions = {}): Promise<{
    out: Buffer;
    code: number;
}> {
    const env = sanitizeInheritedEnvironment(process.env, { scope: 'strict', stripUnsafeExecution: true });
    for (const k of Object.keys(env))
        if (/^GIT_/i.test(k))
            delete env[k];
    Object.assign(env, { GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1', GIT_LFS_SKIP_SMUDGE: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C', ...(opts.index ? { GIT_INDEX_FILE: opts.index } : {}) });
    return new Promise((resolve, reject) => {
        // Only this read-only path probe sees the real configured hooks location. All mutation
        // and object-inspection commands continue to disable hook execution.
        const hookGuard = args.length === 4 && args.join(' ') === 'rev-parse --path-format=absolute --git-path hooks'
            ? [] : ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null')];
        const child = execFile(git, [...hookGuard, '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'merge.autoStash=false', '-c', 'submodule.recurse=false', '-c', 'merge.renormalize=false', ...args], { cwd, windowsHide: true, encoding: 'buffer', env, timeout: 90000, maxBuffer: opts.limit ?? MAX_BUFFER }, (err, out, stderr) => {
            const code = err?.code ?? 0;
            if (typeof code !== 'number' || !(opts.ok ?? [0]).includes(code))
                return reject(Error('MERGE_GIT: ' + String(stderr.toString('utf8') || err?.message || 'git failed').replace(/[\x00-\x08]/g, '').slice(0, 1200)));
            resolve({ out, code });
        });
        child.stdin?.on('error', () => { });
        child.stdin?.end(opts.input);
    });
}
export async function str(cwd: string, git: string, ...args: string[]) { return (await run(cwd, git, args)).out.toString('utf8').trimEnd(); }
const stages = /^(100644|100755|120000|160000) ([a-f\d]+) ([123])\t([\s\S]+)$/;
export type BlobRef = {
    mode: string;
    oid: string;
};
export type Stages = {
    path: string;
    parts: Partial<Record<'1' | '2' | '3', BlobRef>>;
};
export interface Snapshot {
    public: MergePreview;
    tree: string;
    records: Stages[];
}
const gitText = (b: Buffer) => { try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
}
catch {
    return fault('UNSUPPORTED_PATH_ENCODING');
} };
export const splitZ = (b: Buffer) => gitText(b).split('\0').filter(Boolean);
export async function assertRoot(cwd: string, git: string, inspectFilters = true) {
    const actual = await realpath(cwd), top = await realpath(await str(actual, git, 'rev-parse', '--show-toplevel'));
    if (!sameDir(actual, top))
        fault('INVALID_ROOT');
    // Linked worktrees can override executable content filters independently of the common config.
    if (inspectFilters && /^(local|worktree)\s+filter\./m.test((await run(actual, git, [
        'config', '--includes', '--show-scope', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$'
    ], {ok:[0,1]})).out.toString('utf8'))) fault('UNSUPPORTED_LOCAL_FILTER');
    return actual;
}
export async function readOid(cwd: string, git: string, name: string) {
    checkName(name);
    await run(cwd, git, ['check-ref-format', 'refs/heads/' + name]);
    const oid = await str(cwd, git, 'rev-parse', '--verify', '--end-of-options', 'refs/heads/' + name + '^{commit}');
    if (!OID.test(oid))
        fault('INVALID_BRANCH');
    return oid;
}
export type Busy = (dir: string) => Promise<boolean> | boolean;
/** Plumbing must not bypass required policy or execute repository-provided code. */
async function repositoryPolicy(cwd: string, git: string, target: string): Promise<string[]> {
    const [hooks, configs] = await Promise.all([
        str(cwd, git, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks'),
        run(cwd, git, ['config', '--includes', '--null', '--get-regexp',
            '^(commit\\.gpgsign|merge\\.(verifysignatures|gpgsign)|hook\\..*\\.(event|command)|branch\\..*\\.mergeoptions)$'], {ok:[0,1]}),
    ]);
    const blockers = new Set<string>();
    for (const field of configs.out.toString('utf8').split('\0').filter(Boolean)) {
        const newline = field.indexOf('\n');
        const key = newline < 0 ? field : field.slice(0, newline);
        const value = newline < 0 ? '' : field.slice(newline + 1);
        if (key.startsWith('hook.')) blockers.add('repository-hooks');
        if (key === 'branch.' + target + '.mergeoptions' && value.trim()) blockers.add('merge-options');
        if (['commit.gpgsign','merge.verifysignatures','merge.gpgsign'].includes(key) && !/^(false|off|no|0)$/i.test(value.trim())) blockers.add('signing-policy');
    }
    const names = ['pre-commit','pre-merge-commit','prepare-commit-msg','commit-msg','post-commit','post-merge','post-index-change','reference-transaction'];
    const found = await Promise.all(names.map(async name => {
        try { await access(path.join(hooks, name)); return true; }
        catch (e) { if (['ENOENT','ENOTDIR'].includes((e as NodeJS.ErrnoException).code??'')) return false; throw e; }
    }));
    if (found.some(Boolean)) blockers.add('repository-hooks');
    return [...blockers];
}
export async function targetState(root: string, git: string, branch: string, targetOid: string, isBusy: Busy) {
    const blockers = await repositoryPolicy(root, git, branch);
    const wt = (await listHistoryWorkspaces(root, git)).filter(x => x.branch === branch);
    if (wt.length > 1)
        blockers.push('unavailable');
    const w = wt[0];
    if (!w)
        return { dir: null, blockers };
    if (w.locked || w.bare || w.prunable) {
        blockers.push('locked');
        return { dir: w.directory, blockers };
    }
    let dir: string;
    try {
        dir = await assertRoot(w.directory, git);
        const [commonA, commonB, ref, head] = await Promise.all([
            str(root, git, 'rev-parse', '--path-format=absolute', '--git-common-dir').then(v => realpath(v)),
            str(dir, git, 'rev-parse', '--path-format=absolute', '--git-common-dir').then(v => realpath(v)),
            str(dir, git, 'symbolic-ref', 'HEAD'), str(dir, git, 'rev-parse', 'HEAD')
        ]);
        if (!sameDir(dir, w.directory) || !sameDir(commonA, commonB) || ref !== 'refs/heads/' + branch || head !== targetOid)
            fault('TARGET_CHANGED');
    }
    catch {
        blockers.push('unavailable');
        return { dir: w.directory, blockers };
    }
    if (!sameDir(root, dir)) blockers.push(...await repositoryPolicy(dir, git, branch));
    const admin = await str(dir, git, 'rev-parse', '--absolute-git-dir');
    for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer', 'BISECT_START', 'index.lock']) {
        if (await access(path.join(admin, marker)).then(() => true, e => { if (e.code !== 'ENOENT')
            throw e; return false; })) {
            blockers.push('operation');
            break;
        }
    }
    if ((await run(dir, git, ['status', '--porcelain=v1', '-z', '--untracked-files=normal', '--ignore-submodules=none'])).out.length)
        blockers.push('dirty');
    if (await isBusy(dir))
        blockers.push('busy');
    return { dir, blockers };
}
export async function snapshot(root: string, git: string, source: string, target: string, busy: Busy): Promise<Snapshot> {
    checkName(source);
    checkName(target);
    if (source === target)
        fault('SAME_BRANCH');
    const [s, t] = await Promise.all([readOid(root, git, source), readOid(root, git, target)]);
    const [b, ws, ahead] = await Promise.all([run(root, git, ['merge-base', t, s], { ok: [0, 1] }), targetState(root, git, target, t, busy), str(root, git, 'rev-list', '--count', t + '..' + s)]);
    const base = b.out.toString().trim() || null, kind = base === s ? 'already' : base === t ? 'ff' : 'merge';
    const blockers = [...ws.blockers];
    let tree = await str(root, git, 'rev-parse', (kind === 'ff' ? s : t) + '^{tree}');
    const records = new Map<string, Stages>();
    if (!base)
        blockers.push('unrelated');
    if (base && kind === 'merge') {
        // Repository-defined external merge drivers are not executed by a visual preview.
        if ((await run(root, git, ['config', '--name-only', '--get-regexp', '^merge\\..*\\.driver$'], { ok: [0, 1] })).out.length) {
            blockers.push('unsupported-conflict');
        }
        else {
            const r = await run(root, git, ['merge-tree', '--write-tree', '--messages', '-z', t, s], { ok: [0, 1] });
            const fields = gitText(r.out).split('\0');
            tree = fields.shift() ?? '';
            if (!OID.test(tree))
                fault('UNEXPECTED_TREE');
            let i = 0;
            while (i < fields.length && fields[i]) {
                const m = stages.exec(fields[i++]);
                if (!m || !OID.test(m[2]))
                    fault('UNEXPECTED_STAGE');
                const p = m[4], rec = records.get(p) ?? { path: p, parts: {} };
                rec.parts[m[3] as '1' | '2' | '3'] = { mode: m[1], oid: m[2] };
                records.set(p, rec);
            }
            i++;
            while (i < fields.length && fields[i]) {
                const n = Number(fields[i++]);
                if (!Number.isSafeInteger(n) || n < 0 || n > 64 || i + n + 2 > fields.length)
                    fault('UNEXPECTED_MESSAGES');
                i += n;
                const type = fields[i++];
                i++; // human message is intentionally not parsed
                if (type.startsWith('CONFLICT') && !['CONFLICT (contents)', 'CONFLICT (content)', 'CONFLICT (binary)', 'CONFLICT (modify/delete)', 'CONFLICT (add/add)'].includes(type))
                    blockers.push('unsupported-conflict');
            }
            if (r.code === 1 && !records.size)
                blockers.push('unsupported-conflict');
        }
    }
    const paths = splitZ((await run(root, git, ['diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', t, tree, '--'])).out);
    const items = [...records.values()];
    if (items.length > 1000 || items.some(x => x.path.length > 4096))
        fault('TOO_LARGE');
    for (const item of items) {
        const modes = new Set(Object.values(item.parts).map(v => v.mode));
        if ([...modes].some(x => x !== '100644' && x !== '100755') || modes.size > 1)
            blockers.push('unsupported-conflict');
    }
    return { tree, records: items, public: { source, target, sourceOid: s, targetOid: t, base, kind, conflicts: items.map(x => ({ path: x.path, kind: x.parts[1] && x.parts[2] && x.parts[3] ? 'text' : 'file', base: !!x.parts[1], ours: !!x.parts[2], theirs: !!x.parts[3] })), ahead: Number(ahead), changed: paths.length, blockers: [...new Set(blockers)], targetWorkspace: ws.dir } };
}
export async function blobText(root: string, git: string, oid: string | undefined) {
    if (!oid)
        return { text: null, binary: false };
    if (!OID.test(oid))
        fault('INVALID_OBJECT');
    const size = Number(await str(root, git, 'cat-file', '-s', oid));
    if (size > MAX_TEXT)
        return { text: null, binary: true };
    const buf = (await run(root, git, ['cat-file', 'blob', oid], { limit: MAX_TEXT + 1024 })).out;
    if (buf.includes(0))
        return { text: null, binary: true };
    try {
        return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf), binary: false };
    }
    catch {
        return { text: null, binary: true };
    }
}
