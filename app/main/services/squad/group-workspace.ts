import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import type { GroupWorkspace } from "../../../shared/squad-team";
import { emHome, resolveHome } from "../../utils/paths";
import { canonicalPolicyPath, isWithin } from "../permission/access-policy";
import type { GroupFileTracker } from "./group-file-tracker";

type Project = { id: string; path: string; name: string; exists: boolean };
type Selection = { workspace: GroupWorkspace; identity?: string };
export interface GroupDirectory {
  workspace: GroupWorkspace;
  // 只在这次 resolve 对应的一轮群聊中共享，成员切换、追问恢复都沿用同一份文件版本记录。
  files?: GroupFileTracker;
  check(): void;
  ensure(): void;
}

// 渲染进程只可选取主进程签发的目录标识。项目搬家、链接改指或移除后旧选择立即失效。
export class GroupWorkspaces {
  private issued = new Map<string, Selection>();

  constructor(private readonly projects: { get(id: string): Project | undefined; list?(): Project[] },
    private readonly base: () => string) {}

  private describe(project?: Project): Selection | undefined {
    if (project && !project.exists) return;
    const base = project ? "" : path.resolve(resolveHome(this.base() || "~/MomentumProject"));
    const raw = project ? path.resolve(resolveHome(project.path)) : path.join(base, "workspace", "Squad");
    const cwd = canonicalPolicyPath(raw, raw);
    let identity: string | undefined;
    try {
      const info = project ? statSync(cwd, { bigint: true, throwIfNoEntry: false })
        : lstatSync(raw, { bigint: true, throwIfNoEntry: false });
      if (project) {
        if (!info?.isDirectory()) return;
      } else {
        const defaultCwd = path.join(canonicalPolicyPath(base, base), "workspace", "Squad");
        if (path.relative(defaultCwd, cwd) || info && !info.isDirectory()) return;
      }
      // 工作区键保留原值，目录身份只用于识别运行期间同一路径下的新目录。
      // 部分 Linux 文件系统没有创建时间，birthtime 可能随目录内容改变。
      if (info) identity = [info.dev, info.ino, process.platform === "linux" ? "" : info.birthtimeNs].join("/");
    } catch (error) {
      // 一处不可访问的目录不应挡住其他项目或群聊的加载。
      if (error instanceof Error && "code" in error) return;
      throw error;
    }
    if (cwd === path.parse(cwd).root || isWithin(canonicalPolicyPath(emHome(), cwd), cwd)) return;
    const key = createHash("sha256").update(JSON.stringify([project?.id ?? null, cwd])).digest("hex");
    return { workspace: { key, name: project?.name ?? "Squad", projectId: project?.id, path: cwd }, identity };
  }

  list() {
    const defaultDir = this.describe();
    const others = this.projects.list?.().flatMap(project => this.describe(project) ?? []) ?? [];
    const items = [...defaultDir ? [defaultDir] : [], ...others];
    this.issued = new Map(items.map(item => [item.workspace.key, item]));
    return items.map(item => item.workspace);
  }

  resolve(key: string): GroupDirectory {
    // 发送和工具调用只重新校验用户选中的这一项，不遍历其他项目或访问它们的磁盘。
    const selected = this.issued.get(key);
    if (!selected) throw Error("SQUAD_WORKSPACE");
    const { workspace } = selected;
    const check = () => {
      const project = workspace.projectId ? this.projects.get(workspace.projectId) : undefined;
      const current = this.describe(project);
      if (current?.workspace.key !== key || selected.identity !== undefined && selected.identity !== current.identity) {
        throw Error("SQUAD_WORKSPACE");
      }
      // 默认目录首次写入时才会创建。存在后即固定本次选中的目录，不跟随后续列表刷新。
      selected.identity ??= current.identity;
    };
    check();
    return { workspace, check, ensure() {
      check();
      if (!workspace.projectId) mkdirSync(workspace.path, { recursive: true });
      check();
    } };
  }
}
