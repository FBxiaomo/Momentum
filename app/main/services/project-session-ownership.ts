import fs from "node:fs";
import path from "node:path";
import { emHome, resolveHome } from "../utils/paths";
import { isSafeSessionId } from "../../shared/session-id";
import { ensureSessionManagerClass, getPiSessionDirectoryPath } from "./pi-session-dir";
import { getSessionWorkspaceBinding } from "./project-workspace-bindings";
import { headerBelongsToProject, journalEntries, readSessionOwnershipHeader, sessionIdKey, type SessionOwnershipHeader } from "./session-file-lookup";

export interface ProjectSessionScope { projectPath: string; projectId?: string }
export interface OwnedProjectSession {
  sessionId: string;
  projectPath: string;
  file: string;
  directory: string;
  workspacePath: string;
  bound: boolean;
}
export type ProjectSessionOwnership = { ok: true; session: OwnedProjectSession }
  | { ok: false; reason: "invalid" | "missing" | "foreign" | "ambiguous" | "unavailable" };
interface Journal { file: string; header?: SessionOwnershipHeader }

export function sessionProjectPath(input: string): string {
  return path.resolve(resolveHome(input));
}

function checkedProjectPath(scope: ProjectSessionScope): string {
  if (!scope.projectPath || !path.isAbsolute(resolveHome(scope.projectPath))) throw new Error("Invalid project path");
  const root = sessionProjectPath(scope.projectPath);
  if (scope.projectId !== undefined) {
    // 项目 ID 仅由可信注册表绑定；名字和目录编码都不能证明项目身份。
    const data = JSON.parse(fs.readFileSync(path.join(emHome(), "projects.json"), "utf8"));
    if (!Array.isArray(data?.projects)) throw new Error("Project registry unavailable");
    const matches = data.projects.filter((row: { id?: unknown }) => row?.id === scope.projectId);
    if (matches.length !== 1 || typeof matches[0].path !== "string" || !path.isAbsolute(resolveHome(matches[0].path)) ||
        path.relative(root, sessionProjectPath(matches[0].path)) !== "" ||
        data.projects.some((row: { path?: unknown }, i: number, rows: unknown[]) => rows[i] !== matches[0] &&
          typeof row?.path === "string" && path.relative(root, sessionProjectPath(row.path)) === "")) {
      throw new Error("Project identity no longer matches its path");
    }
  }
  return root;
}

function catalog(directory: string) {
  const local: Journal[] = [];
  const byId = new Map<string, Journal[]>();
  for (const entry of journalEntries(path.dirname(directory))) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const dir = path.join(path.dirname(directory), entry.name);
    for (const fileEntry of journalEntries(dir)) {
      if (!fileEntry.name.toLowerCase().endsWith(".jsonl") || fileEntry.isDirectory()) continue;
      const file = path.join(dir, fileEntry.name);
      const header = fileEntry.isFile() ? readSessionOwnershipHeader(file) : undefined;
      const row = { file, header };
      if (path.relative(directory, dir) === "") local.push(row);
      if (header) {
        const key = sessionIdKey(header.id);
        const hits = byId.get(key);
        if (hits) hits.push(row); else byId.set(key, [row]);
      }
    }
  }
  return { local, byId };
}

function classify(journal: Journal, directory: string, root: string): ProjectSessionOwnership {
  const { file, header } = journal;
  if (!header) return { ok: false, reason: "invalid" };
  if (path.relative(path.dirname(file), directory) !== "") return { ok: false, reason: "foreign" };
  try {
    const binding = getSessionWorkspaceBinding(header.id);
    if (binding && path.relative(binding.root, root) !== "") return { ok: false, reason: "foreign" };
    if (!headerBelongsToProject(header, root, binding?.directory)) return { ok: false, reason: header.cwd ? "foreign" : "invalid" };
    return { ok: true, session: { sessionId: header.id, projectPath: root, file, directory, workspacePath: binding?.directory ?? root, bound: !!binding } };
  } catch { return { ok: false, reason: "unavailable" }; }
}

/** G04 的只读边界。失败结果不返回另一项目的文件、路径或元数据。 */
export function inspectProjectSession(scope: ProjectSessionScope, id: string): ProjectSessionOwnership {
  if (!isSafeSessionId(id)) return { ok: false, reason: "invalid" };
  try {
    const root = checkedProjectPath(scope);
    const directory = getPiSessionDirectoryPath(root);
    const hits = catalog(directory).byId.get(sessionIdKey(id));
    if (!hits?.length) return { ok: false, reason: "missing" };
    if (hits.length !== 1) return { ok: false, reason: "ambiguous" };
    if (hits[0]!.header?.id !== id) return { ok: false, reason: "invalid" };
    return classify(hits[0]!, directory, root);
  } catch { return { ok: false, reason: "unavailable" }; }
}

export async function resolveProjectSession(scope: ProjectSessionScope, id: string): Promise<ProjectSessionOwnership> {
  try { await ensureSessionManagerClass(); } catch { return { ok: false, reason: "unavailable" }; }
  return inspectProjectSession(scope, id);
}

/** 兼容旧的只传 ID 的元数据入口；它不是调用方权限判定。G04 应强制传项目身份。 */
export function findUniqueSessionProject(id: string): string | undefined {
  if (!isSafeSessionId(id)) return;
  const hits = catalog(getPiSessionDirectoryPath(process.cwd())).byId.get(sessionIdKey(id));
  if (hits?.length !== 1 || hits[0]?.header?.id !== id) return;
  return getSessionWorkspaceBinding(id)?.root ?? hits[0].header.cwd;
}

export function assertSessionIdAvailable(projectPath: string, id: string): void {
  if (!isSafeSessionId(id) || catalog(getPiSessionDirectoryPath(projectPath)).byId.has(sessionIdKey(id)) || getSessionWorkspaceBinding(id)) {
    throw new Error("Session identity already exists or is invalid");
  }
}

/** 目录内逐条分类；外国记录可以留在共享桶内，未知记录不能当作当前项目。 */
export function inspectProjectHistory(scope: ProjectSessionScope) {
  const root = checkedProjectPath(scope);
  const directory = getPiSessionDirectoryPath(root);
  const { local, byId } = catalog(directory);
  const owned: OwnedProjectSession[] = [];
  const foreign: OwnedProjectSession[] = [];
  const unknown: string[] = [];
  for (const row of local) {
    if (!row.header || byId.get(sessionIdKey(row.header.id))?.length !== 1) { unknown.push(row.file); continue; }
    const result = classify(row, directory, root);
    if (result.ok) { owned.push(result.session); continue; }
    if (result.reason === "foreign") {
      const otherRoot = getSessionWorkspaceBinding(row.header.id)?.root ?? row.header.cwd;
      if (otherRoot && path.relative(getPiSessionDirectoryPath(otherRoot), directory) === "") {
        const other = classify(row, directory, otherRoot);
        if (other.ok) { foreign.push(other.session); continue; }
      }
    }
    unknown.push(row.file);
  }
  return { directory, owned, foreign, unknown };
}
