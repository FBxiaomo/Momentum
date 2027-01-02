import fs from "node:fs";
import path from "node:path";
import { getPiSessionDirectoryPath } from "./pi-session-dir";
import { planProjectHistory } from "./project-session-files";
import { journalEntries, locateSessionOwnershipHeader } from "./session-file-lookup";
import { t } from "./ui-language";

/** 只改可信会话头，不触碰正文；旧前缀与消息条目保持原样。 */
export function rewriteSessionLocation(content: string, cwd: string, parents: ReadonlyMap<string, string> = new Map(), newId?: string): string {
  const location = locateSessionOwnershipHeader(content);
  if (!location) throw new Error("Invalid session journal");
  const { parentSession, ...rest } = JSON.parse(location.raw);
  const parent = typeof parentSession === "string" ? parents.get(path.resolve(parentSession)) : undefined;
  const rewritten = JSON.stringify({ ...rest, cwd, id: newId ?? location.header.id, ...(parent ? { parentSession: parent } : {}) });
  return content.slice(0, location.offset) + rewritten + (location.raw.endsWith("\r") ? "\r" : "") + content.slice(location.end);
}

/** 对共享桶逐项操作。登记失败只撤回本次安装，源记录保留到登记成功。 */
export function relocateProjectSessions<T>(id: string, oldPath: string, newPath: string, commit: () => T): T {
  const conflict = () => new Error(t("messages.projectRelocationHistoryConflict"));
  const history = planProjectHistory({ projectPath: oldPath });
  const to = getPiSessionDirectoryPath(newPath);
  // 无法为已有工作树证明迁址后的 Git 绑定；保留原件，不将工作树降格成项目根。
  if (history.owned.some(session => session.bound)) throw conflict();
  if (path.relative(history.directory, to) === "") {
    if (history.files.length) throw conflict();
    return commit();
  }
  if (journalEntries(to).length) {
    // 已证明属于别的项目的内容可留在碰撞目标桶；迁入路径既有历史、残件和未知项不覆盖。
    const target = planProjectHistory({ projectPath: newPath });
    if (target.owned.length) throw conflict();
  }
  if (history.files.length === 0) return commit();
  const pairs = history.files.map(source => ({ source, target: path.join(to, path.basename(source)) }));
  if (pairs.some(({ target }) => fs.lstatSync(target, { throwIfNoEntry: false }))) throw conflict();
  const parents = new Map(pairs.map(({ source, target }) => [path.resolve(source), target]));
  const stage = fs.mkdtempSync(path.join(path.dirname(to), ".relocate-"));
  const installed: string[] = [];
  let committed = false;
  let preserveStage = false;
  try {
    fs.writeFileSync(path.join(stage, "receipt.json"), JSON.stringify({ id, oldPath, newPath }), { flag: "wx", mode: 0o600 });
    const copy = (source: string, dest: string): void => {
      const stat = fs.lstatSync(source);
      if (stat.isDirectory()) {
        fs.mkdirSync(dest);
        for (const entry of journalEntries(source)) copy(path.join(source, entry.name), path.join(dest, entry.name));
      } else if (!stat.isFile()) throw conflict();
      else if (source.toLowerCase().endsWith(".jsonl")) {
        const text = rewriteSessionLocation(fs.readFileSync(source, "utf8"), newPath, parents);
        fs.writeFileSync(dest, text, { flag: "wx", mode: 0o600 });
      } else fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
    };
    pairs.forEach(({ source }, index) => copy(source, path.join(stage, `new-${index}`)));
    fs.mkdirSync(to, { recursive: true });
    for (const [index, { target }] of pairs.entries()) {
      if (fs.lstatSync(target, { throwIfNoEntry: false })) throw conflict();
      fs.renameSync(path.join(stage, `new-${index}`), target);
      installed.push(target);
    }
    const result = commit();
    committed = true;
    for (const [index, { source }] of pairs.entries()) fs.renameSync(source, path.join(stage, `old-${index}`));
    const containers = history.owned.map(owner => path.join(history.directory, owner.sessionId));
    for (const container of [...new Set(containers)]) {
      try {
        if (fs.lstatSync(container, { throwIfNoEntry: false })?.isDirectory() && journalEntries(container).length === 0) fs.rmdirSync(container);
      } catch { /* 原空目录占用时保留，不影响新路径归属 */ }
    }
    return result;
  } catch (error) {
    if (committed) {
      // 登记已成功，不撤销它或删除剩余源记录；重复 ID 会隔离到人工核对。
      preserveStage = true;
      throw new Error("Project path saved, but old session files were not fully detached", { cause: error });
    }
    for (const target of installed) {
      try { fs.rmSync(target, { recursive: true }); } catch { preserveStage = true; }
    }
    throw error;
  } finally {
    if (!preserveStage) {
      try { fs.rmSync(stage, { recursive: true }); }
      catch (error) { console.warn("[project] Session relocation staging remains:", error); }
    }
  }
}
