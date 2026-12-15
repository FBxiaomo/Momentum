import { lstatSync } from "node:fs";
import path from "node:path";
import { structuredPatch } from "diff";
import type { GroupAction } from "../../../shared/squad-team";
import { canonicalPolicyPath } from "../permission/access-policy";
import { trySnapshot } from "../turn-file-changes";
import { relativeFile } from "./group-delivery";

const limit = 256 * 1024;
const previewLimit = 8192;
const previews = new Map<string, string>();
const writers = new Set<string>();
export function groupActionDiff(id: string) { return previews.get(id) ?? null; }

// Diff text is never put on the event bus, persisted, or sent to a model.
function record(action: GroupAction, before: string | null, after: string) {
  const patch = structuredPatch("", "", before ?? "", after, "", "", { context: 2, timeout: 25 });
  if (!patch || !action.id) return;
  let added = 0, removed = 0, diff = "";
  for (const h of patch.hunks) {
    if (diff.length <= previewLimit) diff += "@@ -" + h.oldStart + "," + h.oldLines + " +" + h.newStart + "," + h.newLines + " @@\n";
    for (const line of h.lines) {
      if (line.startsWith("+")) added++;
      if (line.startsWith("-")) removed++;
      if (diff.length <= previewLimit) diff += line + "\n";
    }
  }
  action.change = { added, removed, truncated: diff.length > previewLimit, created: before === null };
  previews.set(action.id, diff.slice(0, previewLimit));
  if (previews.size > 128) previews.delete(previews.keys().next().value!);
}

function version(file: string) {
  const st = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return st ? [st.dev, st.ino, st.mtimeNs, st.ctimeNs, st.size].join("/") : "missing";
}

export class GroupFileTracker {
  private seen = new Map<string, string>();
  constructor(private readonly root: string) {}

  // Called only after permission approval, with the same absolute path as the SDK.
  async run<T>(action: GroupAction, file: string, announce: () => void, execute: () => Promise<T>): Promise<T> {
    const writing = action.tool === "write" || action.tool === "edit";
    const key = process.platform === "win32" ? file.toLowerCase() : file;
    if (writers.has(key)) throw Error("Another Squad member is writing this file. Read again before retrying.");
    if (path.relative(file, canonicalPolicyPath(file, this.root))) throw Error("File target changed. Read it again.");
    const checked = version(file);
    if (writing && this.seen.has(key) && this.seen.get(key) !== checked) {
      throw Error("File changed since your last access. Read it again before writing.");
    }
    if (writing) writers.add(key);
    try {
      const relative = relativeFile(this.root, file);
      if (relative) {
        action.path = relative;
        announce();
      }
      const before = writing && relative ? trySnapshot(this.root, relative, limit) : undefined;
      const result = await execute();
      if ((result as { isError?: boolean })?.isError) return result;
      try {
        const current = version(file);
        this.seen.set(key, writing ? current : checked);
        if (before !== undefined && relative) {
          const after = trySnapshot(this.root, relative, limit);
          if (after && current === version(file)) record(action, before?.content ?? null, after.content);
        }
      } catch { /* A missing snapshot must never trigger a second write. */ }
      return result;
    } finally {
      if (writing) writers.delete(key);
    }
  }
}
