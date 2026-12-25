import { lstat, open, readdir } from "node:fs/promises";
import path from "node:path";

interface Listed { id: string; cwd: string; path: string }
const PREFIX = 4096, PARALLEL = 8;
const UNKNOWN = Symbol("delegate unusual or incomplete journal to the SDK");

/** Inspect one regular project's file without parsing or retaining any messages. */
async function probe(file: string, cwd: string, id: string, boundCwd?:string) {
  const handle = await open(file, "r");
  try {
    const prefix = Buffer.allocUnsafe(PREFIX);
    const { bytesRead } = await handle.read(prefix, 0, PREFIX, 0);
    if (bytesRead === 0) return false;
    const lineEnd = prefix.subarray(0, bytesRead).indexOf(10);
    if (lineEnd < 0 && bytesRead === PREFIX) return UNKNOWN;
    const line = prefix.toString("utf8", 0, lineEnd < 0 ? bytesRead : lineEnd);
    // The SDK skips invalid/blank prefix lines; fall back rather than losing old journals.
    const row = JSON.parse(line);
    if (row?.type !== "session" || typeof row.id !== "string") return UNKNOWN;
    if (row.id !== id) return false;
    if (typeof row.cwd !== "string" || !path.isAbsolute(row.cwd)) return UNKNOWN;
    return [cwd,boundCwd].some(base=>base&&path.relative(base,row.cwd)==="");
  } finally { await handle.close(); }
}

/** Resolve one ID, not a searchable list. Never trust a filename to assert identity.
 * Duplicate IDs need the SDK's actual last-message ordering, not filesystem mtime.
 * No persistent index: renames, deletes and imports are visible on the next lookup. */
export async function findListedSessionFile(dir: string, cwd: string, id: string,
  list: () => Promise<Listed[]>, boundCwd?:string): Promise<string | undefined> {
  const files = (await readdir(dir, { withFileTypes: true }).catch(() => []))
    .filter(e => e.isFile() && e.name.endsWith(".jsonl")).map(e => path.join(dir, e.name));
  let next = 0, unusual = false;
  const matches: string[] = [];
  await Promise.all(Array.from({ length: Math.min(files.length, PARALLEL) }, async () => {
    while (next < files.length) {
      const file = files[next++]!;
      const hit = await probe(file, cwd, id, boundCwd).catch(() => UNKNOWN);
      if (hit === true) matches.push(file);
      else if (hit === UNKNOWN) unusual = true;
    }
  }));
  if (!unusual && matches.length <= 1) {
    const file = matches[0];
    return file && (await lstat(file).catch(() => null))?.isFile() ? file : undefined;
  }
  // Preserve the SDK's legacy header recognition and duplicate order. Do not
  // follow links or select a different project when default directory names collide.
  const regular = new Set(files);
  for (const row of await list()) {
    if (row.id === id && regular.has(row.path)
      && (!row.cwd || [cwd,boundCwd].some(base=>base&&path.relative(base,row.cwd)===""))
      && (await lstat(row.path).catch(() => null))?.isFile()) return row.path;
  }
  return undefined;
}
