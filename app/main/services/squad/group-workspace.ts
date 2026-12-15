import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import type { GroupWorkspace } from "../../../shared/squad-team";
import { emHome, resolveHome } from "../../utils/paths";
import { canonicalPolicyPath, isWithin } from "../permission/access-policy";

type Project = { id: string; path: string; name: string; exists: boolean };
export interface GroupDirectory {
  workspace: GroupWorkspace;
  check(): void;
  ensure(): void;
}

// 渲染进程只可选取主进程签发的目录标识。项目搬家、链接改指或移除后旧选择立即失效。
export class GroupWorkspaces {
  private issued = new Map<string, GroupWorkspace>();

  constructor(private readonly projects: { get(id: string): Project | undefined; list?(): Project[] },
    private readonly base: () => string) {}

  private describe(project?: Project): GroupWorkspace | undefined {
    if (project && !project.exists) return;
    const base = project ? "" : path.resolve(resolveHome(this.base() || "~/MomentumProject"));
    const raw = project ? path.resolve(resolveHome(project.path)) : path.join(base, "workspace", "Squad");
    const cwd = canonicalPolicyPath(raw, raw);
    try {
      if (project) {
        if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return;
      } else {
        const defaultCwd = path.join(canonicalPolicyPath(base, base), "workspace", "Squad");
        const info = lstatSync(raw, { throwIfNoEntry: false });
        if (path.relative(defaultCwd, cwd) || info && !info.isDirectory()) return;
      }
    } catch (error) {
      // 一处不可访问的目录不应挡住其他项目或群聊的加载。
      if (error instanceof Error && "code" in error) return;
      throw error;
    }
    if (cwd === path.parse(cwd).root || isWithin(canonicalPolicyPath(emHome(), cwd), cwd)) return;
    const key = createHash("sha256").update(JSON.stringify([project?.id ?? null, cwd])).digest("hex");
    return { key, name: project?.name ?? "Squad", projectId: project?.id, path: cwd };
  }

  list() {
    const defaultDir = this.describe();
    const others = this.projects.list?.().flatMap(project => this.describe(project) ?? []) ?? [];
    const items = [...defaultDir ? [defaultDir] : [], ...others];
    this.issued = new Map(items.map(item => [item.key, item]));
    return items;
  }

  resolve(key: string): GroupDirectory {
    // 发送和工具调用只重新校验用户选中的这一项，不遍历其他项目或访问它们的磁盘。
    const workspace = this.issued.get(key);
    if (!workspace) throw Error("SQUAD_WORKSPACE");
    const check = () => {
      const project = workspace.projectId ? this.projects.get(workspace.projectId) : undefined;
      if (this.describe(project)?.key !== key) throw Error("SQUAD_WORKSPACE");
    };
    check();
    return { workspace, check, ensure() {
      check();
      if (!workspace.projectId) mkdirSync(workspace.path, { recursive: true });
      check();
    } };
  }
}
