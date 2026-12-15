import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { applyPatch, reversePatch, formatPatch, OMIT_HEADERS, structuredPatch } from "diff";
import type { TurnFileChangeDetail, TurnFileChangeSummary } from "../../shared/turn-file-changes";
import { resolveHome } from "../utils/paths";
import { FileService } from "./file-service";
import { pathHitsAny, protectedControlPaths } from "./permission/access-policy";
import { listTurnChangeLocations, MAX_TURN_PATCH_BYTES, readTurnChange, saveTurnChange, type StoredFile } from "./turn-file-change-store";

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TURN_BYTES = 16 * 1024 * 1024;
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const MAX_FILES_PER_TURN = 256;

interface Version { content: string; mode: number }
interface CapturedFile {
  path: string;
  before?: Version | null;
  after?: Version | null;
  unavailable?: boolean;
}
interface Manager {
  getSessionId(): string;
  getSessionFile(): string | undefined;
  getBranch(): readonly { id?: string }[];
}

const fileService = new FileService();
interface ActiveTurnChanges {
  run: TurnFileChangeRun;
  manager: Manager;
  onSaved: () => void;
}

const runs = new Map<string, ActiveTurnChanges>();
const delegations = new Map<string, { run: TurnFileChangeRun; parent: ActiveTurnChanges }>();
const operations = new Map<string, Set<{ ambiguous: boolean }>>();

function captureBytes(file: Pick<CapturedFile, "before" | "after"> | undefined): number {
  return Buffer.byteLength(file?.before?.content ?? "") + Buffer.byteLength(file?.after?.content ?? "");
}

function fileKind(file: CapturedFile): StoredFile["kind"] {
  if (file.unavailable || file.before === undefined || file.after === undefined) return "unknown";
  return file.before === null ? "added" : file.after === null ? "deleted" : "modified";
}

function sameVersion(a: Version | null | undefined, b: Version | null | undefined): boolean {
  return a !== undefined && b !== undefined && (a === null ? b === null
    : b !== null && a.content === b.content && a.mode === b.mode);
}
function targetFor(root: string, relative: string): string {
  if (!relative || path.isAbsolute(relative)) throw new Error("文件路径无效");
  const target = path.resolve(root, relative);
  const inside = path.relative(root, target);
  if (!inside || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)
    || inside.split(path.sep).some(part => part === ".git" || part === ".momentum")
    || !fileService.isPathSafe(target, root)
    || pathHitsAny(target, protectedControlPaths(root), root)) throw new Error("文件不在可操作的项目范围内");
  return target;
}

/** A snapshot is usable only when it is a bounded UTF-8 ordinary file. */
function snapshot(root: string, relative: string, limit = MAX_FILE_BYTES): Version | null {
  const target = targetFor(root, relative);
  const named = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
  if (!named) return null;
  if (!named.isFile() || named.nlink !== 1n || named.size > BigInt(limit)) throw new Error("文件无法安全记录");
  const real = fs.realpathSync.native(target);
  const rootReal = fs.realpathSync.native(root);
  const relativeReal = path.relative(rootReal, real);
  if (!relativeReal || relativeReal === ".." || relativeReal.startsWith(`..${path.sep}`) || path.isAbsolute(relativeReal)) {
    throw new Error("文件不在项目内");
  }
  const fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const actual = fs.fstatSync(fd, { bigint: true });
    if (!actual.isFile() || actual.nlink !== 1n || actual.size > BigInt(limit) || actual.dev !== named.dev || actual.ino !== named.ino) throw new Error("文件已变化");
    const buffer = Buffer.allocUnsafe(Number(actual.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = fs.readSync(fd, buffer, length, buffer.length - length, length);
      if (!read) break;
      length += read;
    }
    const bytes = buffer.subarray(0, length);
    const end = fs.fstatSync(fd, { bigint: true });
    const current = fs.lstatSync(target, { bigint: true });
    if (bytes.length > limit || bytes.includes(0) || end.mtimeNs !== actual.mtimeNs
      || current.dev !== actual.dev || current.ino !== actual.ino || current.mtimeNs !== actual.mtimeNs) throw new Error("文件已变化");
    const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return { content, mode: Number(actual.mode & 0o777n) };
  } finally { fs.closeSync(fd); }
}

export function trySnapshot(root: string, relative: string, limit = MAX_FILE_BYTES): Version | null | undefined {
  try { return snapshot(root, relative, limit); } catch { return undefined; }
}

async function makeStoredFile(file: CapturedFile, remaining: number): Promise<{ file: StoredFile; bytes: number }> {
  const kind = fileKind(file);
  const unavailable = { file: { path: file.path, kind, added: null, removed: null }, bytes: 0 };
  if (kind === "unknown") return unavailable;
  await yieldToEventLoop();
  const patch = structuredPatch(file.path, file.path, file.before?.content ?? "", file.after?.content ?? "", "", "", { timeout: 100 });
  if (!patch) return unavailable;
  let added = 0, removed = 0;
  for (const hunk of patch.hunks) for (const line of hunk.lines) {
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  const bytes = Buffer.byteLength(JSON.stringify(patch));
  const undo = { before: fingerprint(file.before!), after: fingerprint(file.after!), mode: file.before?.mode ?? 0 };
  const summary = { path: file.path, kind, added, removed };
  return (patch.hunks.length > 0 || kind !== "modified") && bytes <= MAX_DIFF_BYTES && bytes <= remaining
    ? { file: { ...summary, patch, undo }, bytes }
    : { file: summary, bytes: 0 };
}

class TurnFileChangeRun {
  private readonly id = randomUUID();
  private readonly files = new Map<string, CapturedFile>();
  private bytes = 0;
  private sealed = false;
  private truncated = false;
  private anchorEntryId?: string;

  constructor(readonly root: string) {}

  observe(file: string, expectedAfter?: string, verify?: (before: Version | null, after: Version | null) => boolean): ((succeeded?: boolean) => void) | undefined {
    if (this.sealed) return;
    const relative = path.relative(this.root, path.resolve(file));
    try { targetFor(this.root, relative); } catch { return; }
    if (!this.files.has(relative) && this.files.size >= MAX_FILES_PER_TURN) {
      this.truncated = true;
      return;
    }
    const before = trySnapshot(this.root, relative);
    const key = path.resolve(this.root, relative);
    const operation = { ambiguous: false };
    const active = operations.get(key) ?? new Set<{ ambiguous: boolean }>();
    for (const other of active) { other.ambiguous = true; operation.ambiguous = true; }
    active.add(operation);
    operations.set(key, active);
    return succeeded => {
      active.delete(operation);
      if (!active.size) operations.delete(key);
      if (this.sealed) return;
      if (!this.files.has(relative) && this.files.size >= MAX_FILES_PER_TURN) {
        this.truncated = true;
        return;
      }
      const after = trySnapshot(this.root, relative);
      if (before === undefined && after === undefined && !succeeded) return;
      if (sameVersion(before, after)) return;
      const previous = this.files.get(relative);
      let verified = true;
      try { if (verify && before !== undefined && after !== undefined) verified = verify(before, after); }
      catch { verified = false; }
      let unavailable = operation.ambiguous || before === undefined || after === undefined
        || !!previous?.unavailable || (!!previous && !sameVersion(previous.after, before))
        || (expectedAfter !== undefined && after?.content !== expectedAfter)
        || !verified;
      const first = previous ? previous.before : before;
      const previousBytes = captureBytes(previous);
      const nextBytes = captureBytes({ before: first, after });
      if (this.bytes - previousBytes + nextBytes > MAX_TURN_BYTES) unavailable = true;
      this.bytes += (unavailable ? 0 : nextBytes) - previousBytes;
      this.files.set(relative, unavailable ? { path: relative, unavailable: true } : {
        path: relative, before: first, after,
      });
    };
  }

  async commit(manager: Manager, anchorEntryId: string | undefined, source?: "delegated"): Promise<boolean> {
    this.sealed = true;
    this.anchorEntryId = anchorEntryId;
    const sessionFile = manager.getSessionFile();
    if (!anchorEntryId || !sessionFile) return false;
    const captured = [...this.files.values()].filter(file => file.unavailable || !sameVersion(file.before, file.after));
    if (!captured.length && !this.truncated) return false;
    const files: StoredFile[] = [];
    let diffBytes = 0;
    for (const value of captured) {
      try {
        const item = await makeStoredFile(value, MAX_TURN_PATCH_BYTES - diffBytes);
        files.push(item.file);
        diffBytes += item.bytes;
      } catch {
        files.push({ path: value.path, kind: fileKind(value), added: null, removed: null });
      }
    }
    await saveTurnChange(sessionFile, manager.getSessionId(), { id: this.id, anchorEntryId, source, files, truncated: this.truncated });
    return true;
  }

  markUnavailable(file: string): void {
    const relative = path.relative(this.root, path.resolve(file));
    const previous = this.files.get(relative);
    if (!previous || previous.unavailable) return;
    this.bytes -= captureBytes(previous);
    this.files.set(relative, { path: relative, unavailable: true });
  }

  merge(other: TurnFileChangeRun): void {
    if (this.root !== other.root || this.sealed) throw new Error("文件变更不属于当前回合");
    this.truncated ||= other.truncated;
    for (const [relative, incoming] of other.files) {
      const previous = this.files.get(relative);
      if (!previous && this.files.size >= MAX_FILES_PER_TURN) {
        this.truncated = true;
        continue;
      }
      let merged = incoming;
      if (previous) {
        if (previous.unavailable || incoming.unavailable) merged = { path: relative, unavailable: true };
        else if (sameVersion(previous.after, incoming.before)) {
          merged = { path: relative, before: previous.before, after: incoming.after };
        } else if (sameVersion(incoming.after, previous.before)) {
          merged = { path: relative, before: incoming.before, after: previous.after };
        } else merged = { path: relative, unavailable: true };
      }
      const nextBytes = this.bytes - captureBytes(previous) + captureBytes(merged);
      if (nextBytes > MAX_TURN_BYTES) merged = { path: relative, unavailable: true };
      this.bytes = this.bytes - captureBytes(previous) + captureBytes(merged);
      this.files.set(relative, merged);
    }
  }

  finishDelegation(other: TurnFileChangeRun): { run: TurnFileChangeRun; anchorEntryId?: string } | undefined {
    if (!other.files.size) return;
    if (!this.sealed) { this.merge(other); return; }
    return { run: other, anchorEntryId: this.anchorEntryId };
  }

  seal(): void { this.sealed = true; }
}

export function beginTurnFileChanges(manager: Manager, projectPath: string, onSaved: () => void) {
  const run = new TurnFileChangeRun(fs.realpathSync.native(projectPath));
  const sessionId = manager.getSessionId();
  const active = { run, manager, onSaved };
  runs.set(sessionId, active);
  return {
    async finish(anchorEntryId?: string) {
      try {
        if (await run.commit(manager, anchorEntryId)) onSaved();
      } finally {
        run.seal();
        if (runs.get(sessionId) === active) runs.delete(sessionId);
      }
    },
  };
}

export function beginDelegatedFileChanges(parentSessionId: string, delegationId: string): void {
  const parent = runs.get(parentSessionId);
  if (parent) delegations.set(delegationId, { parent, run: new TurnFileChangeRun(parent.run.root) });
}

export async function finishDelegatedFileChanges(delegationId: string): Promise<void> {
  const change = delegations.get(delegationId);
  if (!change) return;
  delegations.delete(delegationId);
  change.run.seal();
  const late = change.parent.run.finishDelegation(change.run);
  if (late && await late.run.commit(change.parent.manager, late.anchorEntryId, "delegated")) {
    change.parent.onSaved();
  }
}

function findRun(sessionId: string | undefined, ownerId: string | undefined): TurnFileChangeRun | undefined {
  if (ownerId) {
    const delegated = delegations.get(ownerId);
    if (delegated) return delegated.run;
  }
  return sessionId ? runs.get(sessionId)?.run : undefined;
}

export function observeToolFileChanges(
  sessionId: string | undefined,
  ownerId: string | undefined,
  cwd: string,
  name: string,
  input: Record<string, unknown>,
): ((succeeded: boolean) => void) | undefined {
  switch (name.toLowerCase()) {
    case "write":
    case "edit": {
      const file = input.path ?? input.file_path;
      if (typeof file !== "string" || !file.trim()) return;
      const expected = name.toLowerCase() === "write" && typeof input.content === "string" ? input.content : undefined;
      const sdkPath = resolveHome(file.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " "));
      return findRun(sessionId, ownerId)?.observe(path.resolve(cwd, sdkPath), expected);
    }
    case "bash":
    case "powershell":
      if (input.background !== true) return observeTurnPatchCommand(sessionId, ownerId, cwd, input.command);
  }
}

interface LiteralPatch { kind: string; file: string; move?: string; lines: string[] }

/** Accept a shell patch for undo only when its literal operations reproduce the observed bytes. */
function declaredPatchMatches(before: Version | null, after: Version | null, change: LiteralPatch): boolean {
  if (!after) return false;
  if (change.kind === "Add File") {
    if (before || change.lines.some(line => !line.startsWith("+"))) return false;
    const lines = change.lines.map(line => line.slice(1));
    return after.content === (lines.length ? lines.join("\n") + "\n" : "");
  }
  if (!before || change.kind !== "Update File" || before.mode !== after.mode) return false;
  const original = before.content;
  const lf = (original.match(/\n/g) ?? []).length, crlf = (original.match(/\r\n/g) ?? []).length;
  if (/\r(?!\n)/.test(original) || (crlf > 0 && lf !== crlf)) return false;
  const eol = crlf ? "\r\n" : "\n";
  const normalized = original.replace(/\r\n/g, "\n");
  const terminated = normalized.endsWith("\n");
  let lines = normalized ? normalized.split("\n") : [];
  if (terminated) lines.pop();
  const hunks: Array<{ old: string[]; next: string[]; eof: boolean }> = [];
  let hunk: typeof hunks[number] | undefined;
  for (const line of change.lines) {
    if (/^@@(?: .*)?$/.test(line)) { hunk = { old: [], next: [], eof: false }; hunks.push(hunk); continue; }
    if (line === "*** End of File" && hunk) { hunk.eof = true; continue; }
    if (!hunk || ![" ", "+", "-"].includes(line[0] ?? "")) return false;
    if (line[0] !== "+") hunk.old.push(line.slice(1));
    if (line[0] !== "-") hunk.next.push(line.slice(1));
  }
  if (!hunks.length) return false;
  let cursor = 0;
  let comparisons = 0;
  for (const item of hunks) {
    const matches: number[] = [];
    for (let i = cursor; i <= lines.length - item.old.length; i++) {
      if (item.eof && i + item.old.length !== lines.length) continue;
      let matched = true;
      for (let offset = 0; offset < item.old.length; offset++) {
        if (++comparisons > 2_000_000) return false;
        if (item.old[offset] !== lines[i + offset]) { matched = false; break; }
      }
      if (matched) matches.push(i);
      if (matches.length > 1) return false;
    }
    if (matches.length !== 1) return false;
    const at = matches[0]!;
    lines = lines.slice(0, at).concat(item.next, lines.slice(at + item.old.length));
    cursor = at + item.next.length;
  }
  const endsWithNewline = original === "" ? lines.length > 0 : terminated;
  return after.content === lines.join(eol) + (endsWithNewline && lines.length ? eol : "");
}

/** Recognize only literal standalone patch commands; never guess arbitrary shell writes. */
export function observeTurnPatchCommand(sessionId: string | undefined, ownerId: string | undefined, cwd: string, command: unknown): ((succeeded?: boolean) => void) | undefined {
  if (typeof command !== "string" || command.length > MAX_TURN_BYTES) return;
  const bash = /^\s*apply_patch\s+<<\s*(['"])([A-Za-z_][A-Za-z0-9_]*)\1[ \t]*\r?\n([\s\S]*?)\r?\n\2[ \t]*(?:\r?\n)?$/.exec(command);
  const powershell = /^\s*@'\r?\n([\s\S]*?)\r?\n'@[ \t]*\|[ \t]*apply_patch[ \t]*(?:\r?\n)?$/.exec(command);
  const body = bash?.[3] ?? powershell?.[1];
  if (!body || !/^\*\*\* Begin Patch\r?$/m.test(body) || !/^\*\*\* End Patch\r?$/m.test(body)) return;
  const run = findRun(sessionId, ownerId);
  if (!run) return;
  const changes: LiteralPatch[] = [];
  let current: LiteralPatch | undefined;
  for (const line of body.split(/\r?\n/)) {
    const header = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
    if (header?.[1] === "Move to" && current) current.move = path.resolve(cwd, header[2]!);
    else if (header?.[1]) {
      current = { kind: header[1], file: path.resolve(cwd, header[2]!), lines: [] };
      changes.push(current);
    } else if (line === "*** End Patch") current = undefined;
    else if (current) current.lines.push(line);
  }
  if (changes.length > MAX_FILES_PER_TURN) return;
  const paths = changes.flatMap(change => [change.file, ...(change.move ? [change.move] : [])]);
  const duplicates = new Set(paths.filter((file, index) => paths.indexOf(file) !== index));
  const finishes: Array<(succeeded?: boolean) => void> = [];
  const verifyMoves: Array<(succeeded?: boolean) => void> = [];
  for (const change of changes) {
    if (change.move) {
      const sourceBefore = trySnapshot(run.root, path.relative(run.root, change.file));
      const targetBefore = trySnapshot(run.root, path.relative(run.root, change.move));
      const source = run.observe(change.file), target = run.observe(change.move);
      if (source) finishes.push(source);
      if (target) finishes.push(target);
      verifyMoves.push(succeeded => {
        const sourceAfter = trySnapshot(run.root, path.relative(run.root, change.file));
        const targetAfter = trySnapshot(run.root, path.relative(run.root, change.move!));
        if (succeeded === false || !sourceBefore || targetBefore !== null || sourceAfter !== null || !targetAfter
          || duplicates.has(change.file) || duplicates.has(change.move!)
          || !declaredPatchMatches(sourceBefore, targetAfter, change)) {
          run.markUnavailable(change.file); run.markUnavailable(change.move!);
        }
      });
    } else {
      const deletion = change.kind === "Delete File";
      const finish = run.observe(change.file, undefined, (before, after) =>
        !duplicates.has(change.file) && (deletion ? !!before && after === null
          : declaredPatchMatches(before, after, change)));
      if (finish) finishes.push(finish);
    }
  }
  return finishes.length ? succeeded => {
    for (const finish of finishes) finish(succeeded);
    for (const verify of verifyMoves) verify(succeeded);
  } : undefined;
}

function readVisibleTurns(manager: Manager, id?: string) {
  const sessionFile = manager.getSessionFile();
  if (!sessionFile) return [];
  const visible = new Set(manager.getBranch().map(entry => entry.id));
  return listTurnChangeLocations(sessionFile, manager.getSessionId(), Date.now(), id).flatMap(location => {
    try {
      const turn = readTurnChange(location);
      return visible.has(turn.anchorEntryId) ? [{ turn, location }] : [];
    } catch (error) {
      console.warn("[turn-file-changes] 记录无法读取", error);
      return [];
    }
  });
}

export function listTurnFileChanges(manager: Manager): TurnFileChangeSummary[] {
  return readVisibleTurns(manager).map(({ turn, location }) => ({
    id: turn.id, anchorEntryId: turn.anchorEntryId, source: turn.source, expiresAt: location.expiresAt, truncated: turn.truncated,
    files: turn.files.map(({ path, kind, added, removed, hasPatch, undo }) => ({
      path, kind, added, removed, hasDiff: hasPatch === true, ...(undo && hasPatch ? { canUndo: true } : {}),
    })),
  }));
}

export function getTurnFileChangeDetails(manager: Manager, id: string): TurnFileChangeDetail[] {
  const record = readVisibleTurns(manager, id)[0];
  if (!record) return [];
  return readTurnChange(record.location, true).files.flatMap(file => file.patch
    ? [{ path: file.path, diff: formatPatch(file.patch, OMIT_HEADERS) }]
    : []);
}

function fingerprint(value: Version | null): string {
  return value ? createHash("sha256").update(String(value.mode) + ":").update(value.content).digest("hex") : "absent";
}

// Reject all conflicts before changing any file. A later edit is never silently discarded.
export function undoRecordedChanges(manager: Manager, root: string, id: string, only?: string): number {
  if (runs.has(manager.getSessionId()) || [...delegations.values()].some(d => d.parent.manager.getSessionId() === manager.getSessionId()))
    throw Error("Wait for the session to finish.");
  const record = readVisibleTurns(manager, id)[0];
  if (!record) throw Error("Change record unavailable.");
  const turn = readTurnChange(record.location, true);
  const selected = turn.files.filter(f => only === undefined || f.path === only);
  if (!selected.length || (!only && turn.truncated)) throw Error("Incomplete change record.");
  const plan = selected.map(file => {
    const { undo, patch } = file;
    const target = targetFor(root, file.path);
    const relative = path.relative(fs.realpathSync.native(root), fs.realpathSync.native(path.dirname(target)));
    if (relative !== path.dirname(path.relative(root, target)).replace(/^\.$/, "") || /(^|[\\/])\.(git|momentum)([\\/]|$)|:/i.test(file.path))
      throw Error("Unsafe path");
    const after = snapshot(root, file.path);
    if (!undo || !patch || fingerprint(after) !== undo.after) throw Error("File changed or snapshot unavailable: " + file.path);
    const content = patch.hunks.length ? applyPatch(after?.content ?? "", reversePatch(patch), { autoConvertLineEndings: false }) : "";
    if (content === false) throw Error("Cannot reverse patch: " + file.path);
    const before = file.kind === "added" ? null : { content, mode: undo.mode };
    if (fingerprint(before) !== undo.before) throw Error("Snapshot mismatch: " + file.path);
    return { target, name: file.path, before, after };
  });
  function restore(item: typeof plan[number], rollback: boolean) {
    const expected = rollback ? item.before : item.after;
    const next = rollback ? item.after : item.before;
    if (!sameVersion(snapshot(root, item.name), expected)) throw Error("File changed: " + item.name);
    if (!next) { fs.unlinkSync(item.target); return; }
    const tmp = path.join(path.dirname(item.target), ".undo-" + randomUUID());
    fs.writeFileSync(tmp, next.content, { flag: "wx", mode: 0o600 });
    try {
      fs.chmodSync(tmp, next.mode & 0o777);
      if (!sameVersion(snapshot(root, item.name), expected)) throw Error("File changed: " + item.name);
      if (expected) fs.renameSync(tmp, item.target);
      else fs.linkSync(tmp, item.target);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  const done: typeof plan = [];
  try { for (const item of plan) { restore(item, false); done.push(item); } }
  catch (error) {
    const failures: unknown[] = [];
    for (const item of done.reverse()) try { restore(item, true); } catch (e) { failures.push(e); }
    if (failures.length) throw new AggregateError([error, ...failures], "Rollback incomplete, inspect files.");
    throw error;
  }
  return done.length;
}
