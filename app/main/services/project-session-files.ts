import fs from "node:fs";
import path from "node:path";
import { getPiSessionDirectoryPath } from "./pi-session-dir";
import { inspectProjectHistory, inspectProjectSession, type OwnedProjectSession, type ProjectSessionScope } from "./project-session-ownership";
import { headerBelongsToProject, journalEntries, readSessionOwnershipHeader } from "./session-file-lookup";
import { isSafeSessionId } from "../../shared/session-id";

const conflict = () => new Error("Project session ownership is incomplete or conflicting");

function containerPaths(owner: OwnedProjectSession): string[] {
  const dir = getPiSessionDirectoryPath(owner.workspacePath);
  return Array.from(new Set([owner.directory, dir])).filter((bucket, index, buckets) =>
    buckets.findIndex(value => path.relative(value, bucket) === "") === index)
    .map(bucket => path.join(bucket, owner.sessionId));
}

/** 检查所有附属记录后才允许删除、回收或移动；不会跟随联接点。 */
export function sessionContainers(owner: OwnedProjectSession): string[] {
  const walk = (dir: string): void => {
    for (const entry of journalEntries(dir)) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (!entry.isFile()) throw conflict();
      else if (entry.name.toLowerCase().endsWith(".jsonl")) {
        const header = readSessionOwnershipHeader(file);
        if (!header?.cwd || !headerBelongsToProject(header, owner.projectPath, owner.workspacePath)) throw conflict();
      }
    }
  };
  return containerPaths(owner).filter(dir => {
    if (!fs.lstatSync(path.dirname(dir), { throwIfNoEntry: false })) return false;
    journalEntries(path.dirname(dir));
    const entry = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!entry || entry.isFile()) return false; // 自定义 ID 可以与另一会话文件的文件名相同
    if (!entry.isDirectory()) throw conflict();
    walk(dir);
    return true;
  });
}

export function planProjectHistory(scope: ProjectSessionScope) {
  const history = inspectProjectHistory(scope);
  if (history.unknown.length) throw conflict();
  const known = [...history.owned, ...history.foreign];
  const knownFiles = new Set(known.map(session => path.basename(session.file)));
  const containers = new Set(known.flatMap(owner => containerPaths(owner)
    .filter(dir => path.relative(path.dirname(dir), history.directory) === "").map(dir => path.basename(dir))));
  for (const entry of journalEntries(history.directory)) {
    if (!(entry.isFile() && knownFiles.has(entry.name)) && !(entry.isDirectory() && containers.has(entry.name))) throw conflict();
  }
  const files = history.owned.flatMap(owner => [owner.file, ...sessionContainers(owner)]);
  return { ...history, files };
}

/** 子会话归属由唯一主会话、已验证容器布局与子会话头共同确认。 */
export function findProjectSubagent(scope: ProjectSessionScope, requested: string): { file: string; id: string } | undefined {
  if (!path.isAbsolute(requested) || path.extname(requested) !== ".jsonl" || path.basename(path.dirname(requested)) !== "subagents") return;
  const parentId = path.basename(path.dirname(path.dirname(requested)));
  if (!isSafeSessionId(parentId)) return;
  const result = inspectProjectSession(scope, parentId);
  if (!result.ok) return;
  for (const container of containerPaths(result.session)) {
    const dir = path.join(container, "subagents");
    const file = path.join(dir, path.basename(requested));
    if (path.relative(file, requested) !== "" && fs.existsSync(requested)) continue;
    const parents = [path.dirname(path.dirname(container)), path.dirname(container), container, dir];
    if (!parents.every(p => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory())) continue;
    const header = readSessionOwnershipHeader(file);
    if (header?.cwd && headerBelongsToProject(header, result.session.projectPath, result.session.workspacePath)) return { file, id: header.id };
  }
}
