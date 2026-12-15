import type { SquadTask } from "@shared/squad";
import type { SquadRole, SquadRun } from "@shared/squad-team";

// 只从明确的 @、文件名和确实进入请求的消息找关联。缺少记录时不推定某项工作可以保留。
export function revisionImpact(reusable: SquadTask["reusable"], history: SquadRun[], note: string) {
  const workers = (reusable.roles ?? []).filter(role => role !== "lead");
  if (workers.length < 2 || !note.trim()) return;
  const calls = new Map(history.flatMap(run => run.calls.map(call => [call.id, call] as const)));
  const mentions = new Set(Array.from(note.matchAll(/(?:^|[\s，,、。！？!?:：])[@＠]([\p{L}\p{N}_-]+)/gu), m => m[1]!.toLowerCase()));
  const normalized = note.normalize("NFC").toLowerCase();
  const affected = new Set<SquadRole>();
  const related = new Map<SquadRole, Set<SquadRole>>();
  for (const role of workers) {
    const name = reusable.members?.[role];
    const id = reusable.parts[role];
    const call = id && calls.get(id);
    if (!call || call.step !== "produce" || call.role !== role) return;
    if (name && mentions.has(name.toLowerCase()) || history.some(run => run.files.some(file =>
      file.callId === id && normalized.includes(file.name.normalize("NFC").toLowerCase())))) affected.add(role);
    const sources = new Set<SquadRole>();
    for (const input of call.inputs) {
      const peer = calls.get(input);
      if (!peer) return;
      if (peer.role !== "lead" && peer.role !== role) sources.add(peer.role);
    }
    for (const manifest of call.manifests ?? []) sources.add(manifest.role);
    related.set(role, sources);
  }
  if (!affected.size) return;
  const direct = [...affected];
  for (let i = 0; i < workers.length; i++) for (const [role, deps] of related) {
    if ([...deps].some(dependency => affected.has(dependency))) affected.add(role);
  }
  return { direct, redo: [...affected], keep: workers.filter(role => !affected.has(role)) };
}
