import { createHash, randomUUID } from "node:crypto";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import type { SquadMaterial } from "../../../shared/squad-routing";
import { fileTypes } from "./artifacts";
import { isWithin, pathHitsAny, protectedTargetsForMode } from "../permission/access-policy";

const maxBytes = 32 * 1024;
const privateName = /(?:^|[._-])(?:auth|secrets?|tokens?|credentials?|passwords?|key|passwd)(?:$|[._-])/i;
const credential = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|(?:api[_-]?key|secret|password|access[_-]?token)\s*["']?\s*[:=]\s*["']?[^\s"']{8,}|(?:^|\s)(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,})/im;

export async function captureMaterials(root: string, paths: readonly string[]): Promise<SquadMaterial[]> {
  const base = await realpath(root);
  const protectedRoots = protectedTargetsForMode("standard", base);
  if (!paths.length || paths.length > 4) throw Error("SQUAD_MATERIAL");
  const seen = new Set<string>();
  const result: SquadMaterial[] = [];
  let remaining = maxBytes;
  for (const file of paths) {
    const name = path.basename(file);
    const resolved = await realpath(file);
    const relative = path.relative(base, resolved);
    const key = relative.toLowerCase();
    const before = await lstat(file, { bigint: true });
    if (!isWithin(base, resolved) || !before.isFile() || before.nlink !== 1n || before.size > BigInt(remaining) ||
        relative.split(path.sep).some(part => part.startsWith(".") || privateName.test(part)) || seen.has(key) ||
        pathHitsAny(resolved, protectedRoots, base) || !fileTypes.has(path.extname(name).toLowerCase())) throw Error("SQUAD_MATERIAL");
    const handle = await open(resolved, "r");
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.nlink !== 1n) throw Error("SQUAD_MATERIAL");
      const bytes = Buffer.alloc(remaining + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      const after = await handle.stat({ bigint: true });
      if (!bytesRead || bytesRead > remaining || BigInt(bytesRead) !== before.size || after.size !== before.size ||
        after.mtimeNs !== before.mtimeNs || await realpath(file) !== resolved) throw Error("SQUAD_MATERIAL");
      const buffer = bytes.subarray(0, bytesRead);
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
      if (text.includes("\0") || credential.test(text)) throw Error("SQUAD_MATERIAL");
      seen.add(key);
      result.push({ id: randomUUID(), name: relative.split(path.sep).join("/"), bytes: bytesRead, text,
        sha256: createHash("sha256").update(buffer).digest("hex") });
      remaining -= bytesRead;
    } finally { await handle.close(); }
  }
  return result;
}

// 只保留同一窗口最近一次主动选择的快照。任务改版、窗口关闭或切换来源后不能沿用。
export class MaterialSelection {
  private entries = new Map<number, { taskId: string; revision: number; items: SquadMaterial[]; expires: number }>();
  set(owner: number, taskId: string, revision: number, items: SquadMaterial[]) {
    this.entries.set(owner, { taskId, revision, items, expires: Date.now() + 30 * 60_000 });
  }
  clear(owner: number) { this.entries.delete(owner); }
  resolve(owner: number, taskId: string, revision: number, ids: string[]) {
    if (!ids.length) return [];
    const source = this.entries.get(owner);
    if (!source || source.taskId !== taskId || source.revision !== revision || source.expires < Date.now() ||
      new Set(ids).size !== ids.length) throw Error("SQUAD_MATERIAL");
    return ids.map(id => {
      const item = source.items.find(entry => entry.id === id);
      if (!item) throw Error("SQUAD_MATERIAL");
      return item;
    });
  }
}
