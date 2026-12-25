import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, unlink, readdir, stat } from 'node:fs/promises';
import type { MergeChoice, MergeDraft, MergeDiff, MergeFile, MergeFinished, MergeMode, MergePins, MergeValidation } from '../../shared/git-merge';
import { assertRoot, blobText, fault, MAX_TEXT, OID, readOid, run, sameDir, snapshot, splitZ, targetState, type Busy, type Snapshot } from './git-merge-plumbing';
import { withGitMutationLock } from './git-commit-lock';
type Resolution = {
    path: string;
    choice: MergeChoice;
    text?: string;
};
type RecordV1 = {
    version: 1;
    id: string;
    revision?: number;
    root: string;
    mode: MergeMode;
    snap: Snapshot;
    resolutions: Resolution[];
    pendingOid?: string;
};
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const MAX_DRAFT = 8 * 1024 * 1024, MAX_DRAFTS = 32;
const view = (r: RecordV1): MergeDraft => ({ id: r.id, mode: r.mode, revision: r.revision ?? 0, preview: r.snap.public, unresolved: r.snap.records.filter(x => !r.resolutions.some(y => y.path === x.path)).map(x => x.path) });
/** Linear scan: even a 256 KiB file with many openers cannot stall the main process. */
function containsConflictBlock(text: string): boolean {
    let width = 0, divider = false;
    for (const line of text.split(/\r?\n/)) {
        const opening = /^(<{3,})(?: .*|$)$/.exec(line);
        if (opening) { width = opening[1].length; divider = false; continue; }
        if (!width) continue;
        if (/^=+$/.test(line) && line.length === width) { divider = true; continue; }
        if (divider) {
            const closing = /^(>{3,})(?: .*|$)$/.exec(line);
            if (closing && closing[1].length === width) return true;
        }
    }
    return false;
}
export class GitMergeService {
    constructor(private readonly store: string, private readonly getGit: () => string | undefined, private readonly busy: Busy, private readonly reserve?: (directory: string) => () => void) { }
    private get git() { return this.getGit() || 'git'; }
    private directory(root: string) { return path.join(this.store, 'merge-drafts-v1', createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')); }
    private filename(root: string, id: string) { if (typeof id !== 'string' || !UUID.test(id))
        fault('INVALID_DRAFT'); return path.join(this.directory(root), id + '.json'); }
    private async read(root: string, id: string): Promise<RecordV1> {
        const filename = this.filename(root, id);
        if ((await stat(filename)).size > MAX_DRAFT)
            fault('DRAFT_TOO_LARGE');
        const r: RecordV1 = JSON.parse(await readFile(filename, 'utf8'));
        if (r.version !== 1 || r.id !== id || !sameDir(root, r.root) || !OID.test(r.snap.tree) || !OID.test(r.snap.public.targetOid) || !OID.test(r.snap.public.sourceOid) || !Array.isArray(r.resolutions))
            fault('INVALID_DRAFT');
        return r;
    }
    private async write(r: RecordV1) {
        const data = JSON.stringify(r);
        if (Buffer.byteLength(data) > MAX_DRAFT)
            fault('DRAFT_TOO_LARGE');
        const dir = this.directory(r.root);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const f = this.filename(r.root, r.id), tmp = path.join(dir, randomUUID() + '.tmp');
        try {
            await writeFile(tmp, data, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
            await rename(tmp, f);
        }
        finally {
            await this.remove(tmp);
        }
    }
    private async remove(f: string) { await unlink(f).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT')
        throw e; }); }
    private async pinned(root: string, p: MergePins) { const [s, t] = await Promise.all([readOid(root, this.git, p.source), readOid(root, this.git, p.target)]); if (s !== p.sourceOid || t !== p.targetOid)
        fault('STALE'); }
    async preview(dir: string, source: string, target: string) { return (await snapshot(await assertRoot(dir, this.git), this.git, source, target, this.busy)).public; }
    async start(dir: string, p: MergePins, mode: MergeMode = 'auto', authorize: () => void = () => { }) {
        if (!p || typeof p !== 'object' || !OID.test(p.sourceOid) || !OID.test(p.targetOid) || !['auto', 'merge-commit'].includes(mode))
            fault('INVALID_REQUEST');
        const root = await assertRoot(dir, this.git);
        return withGitMutationLock(root, async () => {
            const s = await snapshot(root, this.git, p.source, p.target, this.busy);
            if (s.public.targetOid !== p.targetOid || s.public.sourceOid !== p.sourceOid)
                fault('STALE');
            if (s.public.blockers.length)
                fault('BLOCKED: ' + s.public.blockers.join(', '));
            if ((await this.drafts(root)).length >= MAX_DRAFTS)
                fault('DRAFT_LIMIT');
            const r: RecordV1 = { version: 1, id: randomUUID(), root, mode, snap: s, resolutions: [] };
            authorize();
            await this.write(r);
            return view(r);
        }, this.git);
    }
    async drafts(dir: string): Promise<MergeDraft[]> {
        const root = await assertRoot(dir, this.git);
        const files = await readdir(this.directory(root)).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT')
            return []; throw e; });
        return Promise.all(files.filter(x => x.endsWith('.json') && UUID.test(x.slice(0, -5))).slice(0, MAX_DRAFTS).map(async (x) => view(await this.read(root, x.slice(0, -5)))));
    }
    async getDraft(dir: string, id: string) { const root = await assertRoot(dir, this.git); const r = await this.read(root, id); await this.pinned(root, r.snap.public); return view(r); }
    // An unreferenced merge-tree can be pruned during a long suspension. Rebuild only from the
    // same pinned heads, and only if the result is identical to the reviewed tree.
    private async ensureTree(root: string, r: RecordV1) {
        if (r.snap.public.kind !== 'merge')
            return;
        const exists = await run(root, this.git, ['cat-file', '-e', r.snap.tree + '^{tree}'], { ok: [0, 1, 128] });
        if (exists.code === 0)
            return;
        await this.pinned(root, r.snap.public);
        const s = await snapshot(root, this.git, r.snap.public.source, r.snap.public.target, this.busy);
        if (s.tree !== r.snap.tree || s.public.sourceOid !== r.snap.public.sourceOid || s.public.targetOid !== r.snap.public.targetOid)
            fault('DRAFT_EXPIRED');
    }
    private async file(root: string, r: RecordV1, p: string): Promise<MergeFile> {
        const stage = r.snap.records.find(s => s.path === p);
        if (!stage)
            fault('UNKNOWN_CONFLICT');
        const parts = stage.parts;
        const [base, ours, theirs] = await Promise.all([parts[1], parts[2], parts[3]].map(v => blobText(root, this.git, v?.oid)));
        const resolution = r.resolutions.find(x => x.path === p);
        let result: string | null = null, binary = base.binary || ours.binary || theirs.binary;
        if (resolution)
            result = resolution.choice === 'ours' ? ours.text : resolution.choice === 'theirs' ? theirs.text : resolution.text ?? '';
        else if (!binary) {
            await this.ensureTree(root, r);
            const raw = (await run(root, this.git, ['ls-tree', '-z', r.snap.tree, '--', p])).out.toString();
            const oid = /^[0-7]+ blob ([a-f\d]+)\t/.exec(raw)?.[1];
            const merged = await blobText(root, this.git, oid);
            result = merged.text;
            binary = merged.binary;
        }
        return { path: p, base: base.text, ours: ours.text, theirs: theirs.text, result, binary };
    }
    async conflict(dir: string, id: string, p: string) { const root = await assertRoot(dir, this.git), r = await this.read(root, id); await this.pinned(root, r.snap.public); return this.file(root, r, p); }
    async resolve(dir: string, id: string, p: string, choice: MergeChoice, text?: string, authorize: () => void = () => { }, expectedRevision?: number) {
        const root = await assertRoot(dir, this.git);
        return withGitMutationLock(root, async () => {
            const r = await this.read(root, id);
            await this.pinned(root, r.snap.public);
            if (expectedRevision !== undefined && expectedRevision !== (r.revision ?? 0))
                fault('DRAFT_CHANGED');
            if (!r.snap.records.some(x => x.path === p) || !['ours', 'theirs', 'manual'].includes(choice))
                fault('INVALID_RESOLUTION');
            if (choice === 'manual' && (typeof text !== 'string' || Buffer.byteLength(text) > MAX_TEXT || text.includes('\0') || (await this.file(root, r, p)).binary))
                fault('INVALID_TEXT');
            if (choice === 'manual' && typeof text === 'string') {
                if (containsConflictBlock(text))
                    fault('UNRESOLVED_MARKERS');
            }
            r.resolutions = r.resolutions.filter(v => v.path !== p);
            r.resolutions.push({ path: p, choice, ...(choice === 'manual' ? { text } : {}) });
            delete r.pendingOid;
            r.revision = (r.revision ?? 0) + 1;
            authorize();
            await this.write(r);
            return view(r);
        }, this.git);
    }
    /** Rebuild from the pinned tree into a private Git index. Never stage into the user's actual index. */
    private async resultTree(root: string, r: RecordV1) {
        await this.ensureTree(root, r);
        if (!r.resolutions.length)
            return r.snap.tree;
        const index = path.join(this.directory(root), randomUUID() + '.index');
        try {
            await run(root, this.git, ['read-tree', r.snap.tree], { index });
            const lines: Buffer[] = [];
            for (const v of r.resolutions) {
                const stage = r.snap.records.find(s => s.path === v.path);
                if (!stage)
                    fault('INVALID_DRAFT');
                const { parts } = stage;
                let entry = parts[v.choice === 'ours' ? 2 : 3];
                if (v.choice === 'manual') {
                    const mode = parts[2]?.mode ?? parts[3]?.mode;
                    if (mode !== '100644' && mode !== '100755')
                        fault('INVALID_MODE');
                    const oid = (await run(root, this.git, ['hash-object', '-w', '--stdin'], { input: v.text })).out.toString().trim();
                    if (!OID.test(oid))
                        fault('INVALID_OBJECT');
                    entry = { mode, oid };
                }
                lines.push(Buffer.from((entry ? entry.mode + ' ' + entry.oid : '0 ' + '0'.repeat(r.snap.tree.length)) + '\t' + v.path + '\0'));
            }
            await run(root, this.git, ['update-index', '-z', '--index-info'], { index, input: Buffer.concat(lines) });
            const tree = (await run(root, this.git, ['write-tree'], { index })).out.toString().trim();
            if (!OID.test(tree))
                fault('INVALID_TREE');
            return tree;
        }
        finally {
            await this.remove(index);
            await this.remove(index + '.lock');
        }
    }
    async diff(dir: string, id: string, p?: string, skip = 0): Promise<MergeDiff> {
        const root = await assertRoot(dir, this.git), r = await this.read(root, id);
        if (!Number.isSafeInteger(skip) || skip < 0 || p !== undefined && (typeof p !== 'string' || p.length > 4096))
            fault('INVALID_REQUEST');
        await this.pinned(root, r.snap.public);
        const tree = await this.resultTree(root, r), args = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
        const paths = splitZ((await run(root, this.git, [...args, '--name-only', '-z', r.snap.public.targetOid, tree, '--'])).out);
        let patch: string | null = null, truncated = false;
        if (p !== undefined) {
            if (!paths.includes(p))
                fault('INVALID_PATH');
            const result = await run(root, this.git, [...args, '--patch', '--unified=3', r.snap.public.targetOid, tree, '--', p], { limit: MAX_DRAFT }).catch(e => { if (String(e).includes('maxBuffer'))
                return null; throw e; });
            patch = result ? result.out.subarray(0, 96 * 1024).toString('utf8') : null;
            truncated = !result || result.out.length > 96 * 1024;
        }
        return { files: paths.slice(skip, skip + 100), total: paths.length, patch, truncated };
    }
    async validate(dir: string, id: string): Promise<MergeValidation> {
        const root = await assertRoot(dir, this.git), r = await this.read(root, id);
        await this.pinned(root, r.snap.public);
        const complete = view(r).unresolved.length === 0;
        const tree = await this.resultTree(root, r), report = await run(root, this.git, ['diff', '--no-ext-diff', '--no-textconv', '--check', r.snap.public.targetOid, tree, '--'], { ok: [0, 1, 2, 3] });
        const findings = report.out.toString('utf8').split(/\r?\n/).filter(Boolean).slice(0, 40).map(line => line.slice(0, 512));
        return { complete, passed: complete && report.code === 0, findings, scope: 'git-diff-check' };
    }
    async cancel(dir: string, id: string, authorize: () => void = () => { }) {
        const root = await assertRoot(dir, this.git, false);
        return withGitMutationLock(root, async () => { await this.read(root, id); authorize(); await this.remove(this.filename(root, id)); }, this.git);
    }
    async finish(dir: string, id: string, authorize: () => void = () => { }, expectedRevision?: number): Promise<MergeFinished> {
        const root = await assertRoot(dir, this.git);
        return withGitMutationLock(root, async () => {
            const r = await this.read(root, id), p = r.snap.public;
            const kind = p.kind === 'ff' && r.mode === 'merge-commit' ? 'merge' : p.kind;
            // A process may have exited after Git completed but before the draft record was removed.
            if (r.pendingOid && await readOid(root, this.git, p.target) === r.pendingOid) {
                authorize();
                await this.remove(this.filename(root, id));
                return { oid: r.pendingOid, kind };
            }
            if (expectedRevision !== undefined && expectedRevision !== (r.revision ?? 0))
                fault('DRAFT_CHANGED');
            await this.pinned(root, p);
            if (view(r).unresolved.length)
                fault('UNRESOLVED');
            const state = await targetState(root, this.git, p.target, p.targetOid, this.busy);
            if (state.dir !== p.targetWorkspace || state.blockers.length)
                fault('BLOCKED: ' + ([...state.blockers, ...(state.dir !== p.targetWorkspace ? ['target-changed'] : [])].join(', ')));
            const release = this.reserve?.(state.dir ?? root);
            try {
                let oid = kind === 'already' ? p.targetOid : p.sourceOid;
                if (kind === 'merge') {
                    const tree = await this.resultTree(root, r);
                    const written = await run(root, this.git, ['commit-tree', tree, '-p', p.targetOid, '-p', p.sourceOid, '-m', 'Merge ' + p.source + ' into ' + p.target]);
                    oid = written.out.toString().trim();
                    if (!OID.test(oid))
                        fault('INVALID_OBJECT');
                }
                r.pendingOid = oid;
                await this.write(r);
                const again = await targetState(root, this.git, p.target, p.targetOid, this.busy);
                if (again.dir !== state.dir || again.blockers.length)
                    fault('BLOCKED: ' + ([...again.blockers, ...(again.dir !== state.dir ? ['target-changed'] : [])].join(', ')));
                await this.pinned(root, p);
                authorize();
                if (kind !== 'already') {
                    if (state.dir) {
                        await run(state.dir, this.git, ['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', oid]);
                    }
                    else {
                        await run(root, this.git, ['update-ref', '-m', 'Momentum: merge ' + p.source, 'refs/heads/' + p.target, oid, p.targetOid]);
                    }
                }
                if (await readOid(root, this.git, p.target) !== oid)
                    fault('FINAL_REF_MISMATCH');
                await this.remove(this.filename(root, id));
                return { oid, kind };
            }
            finally {
                release?.();
            }
        }, this.git);
    }
}
