import { randomUUID,randomBytes,createHash } from "crypto";
import fs from "fs";
import path from "path";
import os from "node:os";
import { app, shell } from "electron";
import { Store } from "./store";
import {initializeProjectRules,discoverProjectRules,initialProjectRuleOwnership,applyInitialProjectProfile,assertInitialProjectRules,finishInitialProjectProfile,initialProjectProfileContent,restoreInitialProjectRules,type ProjectRuleOwnership} from "./project-rule-files";
import {lockConfigDirectory} from "./native-config-storage";
import { ConfigProtectionError, readProtectedJsonOrThrow } from "./config-protection";
import {listActiveChatProjectIds, listOpenProjectIds} from "./window-manager";
import { canonicalPolicyPath } from "./permission/access-policy";
import { closeRunJsonWatchers, hasRunningProjectProcess } from "./process-service";
import { relocateProjectSessions } from "./project-session-relocation";
import { withSessionCreationLock } from "./session-permission-gate";
import { t } from "./ui-language";
import { resolveHome, emHome } from "../utils/paths";
import { ensureSessionManagerClass } from "./pi-session-dir";
import { planProjectHistory } from "./project-session-files";
import { inspectProjectSession } from "./project-session-ownership";

interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  lastOpenedAt: string;
  status: "setup" | "development" | "completed";
  description: string;
  creationKind?: "blank";
  /** 新空项目创建时的自动记录选择；导入已有目录不自动接管旧记录。 */
  autoMemoryRecords?: boolean;
  creationRules?:ProjectRuleOwnership;
}

function getTemplateDir(): string {
  // Production: template is bundled as extraResource
  // process.resourcesPath exists only in Electron, not in plain Node/vitest
  const resourcesPath = (process as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const bundled = path.join(resourcesPath, "template");
    if (fs.existsSync(bundled)) return bundled;
  }
  // Development: __dirname = app/main/dist → up 3 levels to project root → template/
  return path.resolve(__dirname, "..", "..", "..", "template");
}

function readProjectsForMutation(store: Store): Project[] {
  // 不把 Store 的显示用空数组回退当作可写项目表。G03 的事务保护仍由 Store 提供。
  const file = path.join(store.getDataDir(), "projects.json");
  const projects = readProtectedJsonOrThrow(file, {
    dataDir: store.getDataDir(),
    validate(value: unknown): Project[] | undefined {
      const data = value as { projects?: Project[]; migration?: { schemaVersion?: number } } | null;
      if ((data?.migration?.schemaVersion ?? 1) > 1) throw new ConfigProtectionError("unsupported_version", file, "项目表版本不受支持，未修改原件");
      if (!Array.isArray(data?.projects)) return undefined;
      const ids = new Set<string>();
      for (const row of data.projects) {
        if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id) || typeof row.path !== "string" ||
            !path.isAbsolute(resolveHome(row.path))) return undefined;
        ids.add(row.id);
      }
      return data.projects;
    },
  });
  if (!projects) throw new ConfigProtectionError("unreadable", file, "项目表缺失，未执行更改");
  return projects;
}

function assertNoUnverifiedLegacyHistory(projectPath: string): void {
  const encoded = projectPath.split(/[:/\\]/).join("-");
  const dir = path.join(emHome(), "projects", encoded);
  if (fs.lstatSync(dir, { throwIfNoEntry: false })) throw new Error("Legacy session ownership cannot be verified; its files were preserved");
}

function assertUnoccupiedProjectPath(projects: Project[], id: string, target: string): void {
  const canonical = canonicalPolicyPath(resolveHome(target), process.cwd());
  if (projects.some(other => other.id !== id && path.relative(canonicalPolicyPath(resolveHome(other.path), process.cwd()), canonical) === "")) {
    throw new Error(t("messages.projectRelocationOccupied"));
  }
}

/** lastOpenedAt → 时间戳。缺失/非法（旧数据、手改过的 json）一律当 0 排到最后，避免 NaN 打乱顺序 */
export function openedAt(p: { lastOpenedAt?: string }): number {
  const t = Date.parse(p.lastOpenedAt ?? "");
  return Number.isNaN(t) ? 0 : t;
}

function hasProjectDirectory(directory: string): boolean {
  try { return fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory() === true; }
  catch { return false; }
}

/** The renderer can identify its creation request, but only the host seals the
 * ownership proof after the actual new session is ready. */
export function creationSessionReady(service:Pick<ProjectService,"finishCreation">,projectPath:string,resumeSessionId:string|null|undefined,payload?:{details?:Record<string,unknown>}):(()=>void)|undefined {
  if(!["project-created","direct-create"].includes(String(payload?.details?.kind)))return;
  if(resumeSessionId)throw new Error("创建首条消息不能重发到已有会话，请沿原会话继续");
  const id=payload?.details?.creationProjectId,revision=payload?.details?.creationRevision;
  if(typeof id!=="string"||!id||typeof revision!=="string"||!/^[a-f0-9]{64}$/u.test(revision))throw new Error("新建配置凭据缺失，请重新打开创建流程核对；未发送首条消息");
  return ()=>service.finishCreation(projectPath,id,revision);
}

export function finishCreationOwnership(store:Store,projectPath:string,projectId:string,expectedRevision:string):void {
  if(!store.getProjects().some(project=>project.id===projectId&&path.resolve(project.path)===path.resolve(projectPath)&&project.creationRules?.revision===expectedRevision&&!project.creationRules.preparedHash))throw new Error("新建项目配置已变化，请重新确认后再启动");
  const metadata=fs.lstatSync(path.join(path.resolve(projectPath),".momentum"),{throwIfNoEntry:false});if(metadata&&(!metadata.isDirectory()||metadata.isSymbolicLink()))throw new Error("新建配置目录已被替换，未启动会话");
  const release=lockCreationOwnership(store,projectPath);
  try{
    const projects=store.getProjects(),project=projects.find(item=>item.id===projectId&&path.resolve(item.path)===path.resolve(projectPath));
    if(!project?.creationRules||project.creationRules.revision!==expectedRevision||project.creationRules.preparedHash)throw new Error("新建项目配置已变化，请重新确认后再启动");
    assertInitialProjectRules(project.path,project.creationRules);delete project.creationRules;store.saveProjects(projects);finishInitialProjectProfile(project.path);
  }finally{release();}
}

/** Serializes ownership changes across windows while keeping ordinary takeover off the project filesystem. */
function lockCreationOwnership(store: Store, projectPath?: string): () => void {
  const releaseRegistry = lockConfigDirectory(path.join(store.getDataDir(), ".control-tmp", "project-creation"));
  if (!projectPath) return releaseRegistry;
  try {
    const releaseProject = lockConfigDirectory(path.join(path.resolve(projectPath), ".momentum"));
    return () => { try { releaseProject(); } finally { releaseRegistry(); } };
  } catch (error) { releaseRegistry(); throw error; }
}

/** Ordinary chat takes over the project without claiming or rewriting its rules. */
export function releaseCreationOwnership(store:Store,projectPath:string):void {
  const initial=store.getProjects().find(project=>path.resolve(project.path)===path.resolve(projectPath));if(!initial?.creationRules)return;
  const release=lockCreationOwnership(store);
  try{
    const projects=store.getProjects(),project=projects.find(item=>item.id===initial.id&&path.resolve(item.path)===path.resolve(projectPath));if(!project?.creationRules)return;
    if (project.creationRules.preparedHash) throw new Error("上次新建项目的配置保存未完成，请在新建项目中填写原项目名称和目录后重试");
    delete project.creationRules;store.saveProjects(projects);finishInitialProjectProfile(project.path);
  }finally{release();}
}

function containsPath(parent: string, target: string): boolean {
  const relative = path.relative(parent, target);
  return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
}

type ProjectPathMatcher = (directory: string) => boolean;
interface ProjectRemovalRuntime {
  reserve: (matches: ProjectPathMatcher) => () => void;
  assertIdle: (matches: ProjectPathMatcher) => void;
  releaseIdle: (matches: ProjectPathMatcher) => Promise<void>;
}

function getProjectTrashPath(projectPath: string): string {
  const home = os.homedir();
  const protectedTrees = [
    path.join(home, ".momentum"),
    emHome(),
    app.getAppPath(),
    path.dirname(process.execPath),
    process.resourcesPath,
  ].filter((directory): directory is string => Boolean(directory));
  const assertAllowed = (target: string) => {
    if (target === path.parse(target).root || containsPath(target, home) ||
      protectedTrees.some(directory => containsPath(target, directory) || containsPath(directory, target))) {
      throw new Error(t("messages.projectTrashProtected"));
    }
  };

  const target = path.resolve(resolveHome(projectPath));
  assertAllowed(target);
  // 使用真实路径识别父级目录链接和 Windows 联接点；项目目录本身必须是普通目录。
  if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(t("messages.projectRelocationInvalidDirectory"));
  }
  const realTarget = fs.realpathSync.native(target);
  assertAllowed(realTarget);
  for (const directory of [home, ...protectedTrees]) {
    if (!fs.existsSync(directory)) continue;
    const realDirectory = fs.realpathSync.native(directory);
    if (containsPath(realTarget, realDirectory) || (directory !== home && containsPath(realDirectory, realTarget))) {
      throw new Error(t("messages.projectTrashProtected"));
    }
  }
  return realTarget;
}

export class ProjectService {
  private templateDir: string;
  private readonly deletingProjects = new Set<string>();
  private readonly trashingPaths = new Map<string, ProjectPathMatcher>();

  constructor(private store: Store, templateDir?: string) {
    this.templateDir = templateDir ?? getTemplateDir();
  }

  private listedProjects(): Project[] {
    // 系统 workspace 目录不是用户项目，过滤掉防止误删
    const settings = this.store.getSettings();
    const base = resolveHome(settings.defaultProjectDir || "~/MomentumProject");
    const workspaceDir = path.resolve(base, "workspace");
    return this.store.getProjects()
      .filter((p) => path.resolve(p.path) !== workspaceDir);
  }

  /** Match list() visibility without stat-ing every other directory on each remote snapshot. */
  getListed(id: string) {
    const project = this.listedProjects().find(p => p.id === id);
    return project && hasProjectDirectory(project.path) ? project : undefined;
  }

  list(): Array<Project & { exists: boolean }> {
    return this.listedProjects()
      .map((p) => ({
        ...p,
        exists: hasProjectDirectory(p.path),
      }))
      // 最近打开在前（打开项目弹窗的默认顺序）。排序放这里，UI 与其它调用方共用同一顺序。
      // sort 稳定(ES2019+)：lastOpenedAt 相同的按 projects.json 原有顺序，不会来回抖
      .sort((a, b) => openedAt(b) - openedAt(a));
  }

  create(opts: { name: string; path: string; directoryName?: string; kind?: "blank" }): Project {
    const projects = readProjectsForMutation(this.store);
    const basePath = resolveHome(opts.path);
    const directoryName = opts.directoryName ?? opts.name;
    // 名称含路径分隔符会解析成嵌套目录（用户可能从翻译/粘贴带入）——先拒绝再解析
    if (!directoryName.trim() || directoryName === "." || directoryName === ".." || /[\\/]/.test(directoryName)) {
      throw new Error(`项目文件夹名称无效：${directoryName}`);
    }
    if (process.platform === "win32" && (
      /[<>:"|?*]|[. ]$/u.test(directoryName) ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(directoryName) ||
      Array.from(directoryName).some(character => character.charCodeAt(0) < 32)
    )) throw new Error(`Windows 项目文件夹名称无效：${directoryName}`);
    const resolvedPath = path.resolve(basePath, directoryName);
    const targetDir = resolvedPath;
    if (opts.kind === "blank") {
      const pathKey = (value: string) => process.platform === "win32" ? path.resolve(value).toLowerCase() : path.resolve(value);
      if (projects.some(project => pathKey(project.path) === pathKey(targetDir))) {
        throw new Error("该目录已登记为项目，请打开原项目或选择其他位置");
      }
      if (fs.lstatSync(targetDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error("白板项目不能创建在文件夹链接上");
      }
    }
    // 目录冲突防护：已存在且非空 = 拒绝创建——静默把模板合进既有目录会造成不可逆数据污染
    //（曾发生：重复创建同名项目 → 旧内容混入模板；空目录已存在则允许（可复用预建目录））
    if (fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0) {
      throw new Error(`目标目录已存在且非空，创建已取消：${targetDir}——请换一个项目名称或目录`);
    }
    const project: Project = {
      id: randomUUID(),
      name: opts.name,
      path: resolvedPath,
      createdAt: new Date().toISOString(),
      lastOpenedAt: new Date().toISOString(),
      status: "setup",
      description: "",
      autoMemoryRecords: this.store.getSettings().memory?.enabled === true,
    };

    fs.mkdirSync(targetDir, { recursive: true });
    if (opts.kind === "blank") {
      project.creationKind = "blank";
      const warning = initializeProjectRules(targetDir, fs.readFileSync(path.join(this.templateDir, "AGENTS.md"), "utf8"), project.name, false);
      if (warning) throw new Error(warning);
      finishInitialProjectProfile(targetDir);
    } else {
      this.copyTemplate(targetDir, project.name);
      project.creationRules=initialProjectRuleOwnership(targetDir);
    }

    projects.push(project);
    this.store.saveProjects(projects);
    return project;
  }

  /** Keep profile assets and the generated rule suffix under one project lock.
   * The registry's ownership proof survives an app restart and is never inferred. */
  saveCreationProfile(projectPath:string,specification:string,saveProfile:()=>void|(()=>void)):{creationRulesHash:string;creationRevision:string} {
    if(!this.store.getProjects().some(project=>path.resolve(project.path)===path.resolve(projectPath)&&project.creationRules))throw new Error("新建规则所有权不可验证或首次会话已启动，未自动覆盖项目规则；请在项目中明确核对配置");
    const metadata=fs.lstatSync(path.join(path.resolve(projectPath),".momentum"),{throwIfNoEntry:false});if(metadata&&(!metadata.isDirectory()||metadata.isSymbolicLink()))throw new Error("新建配置目录已被替换，已保留原件；未应用新配置");
    const release=lockCreationOwnership(this.store,projectPath);
    try{
      const projects=this.store.getProjects(),project=projects.find(item=>path.resolve(item.path)===path.resolve(projectPath));
      if(!project?.creationRules)throw new Error("新建规则所有权不可验证或首次会话已启动，未自动覆盖项目规则；请在项目中明确核对配置");
      let proof={hash:project.creationRules.hash,baseBytes:project.creationRules.baseBytes},before:Buffer;
      try{before=assertInitialProjectRules(project.path,proof);}
      catch(error){if(!project.creationRules.preparedHash)throw error;proof={...proof,hash:project.creationRules.preparedHash};before=assertInitialProjectRules(project.path,proof);}
      const nextHash=createHash("sha256").update(initialProjectProfileContent(before,proof.baseBytes,specification)).digest("hex"),revision=randomBytes(32).toString("hex");
      // Revoke old receipts before touching any profile/design asset. The planned
      // hash lets a retry recognize our own rule replacement after interruption.
      project.creationRules={...proof,preparedHash:nextHash};this.store.saveProjects(projects);
      let rollbackAssets: void | (() => void) = undefined;
      try{
        rollbackAssets = saveProfile();
        const current=this.store.getProjects(),target=current.find(item=>item.id===project.id);
        if(!target?.creationRules||target.creationRules.hash!==proof.hash||target.creationRules.preparedHash!==nextHash||target.creationRules.revision!==undefined)throw new Error("新建项目状态已变化，请重新读取后再试");
        const owned=applyInitialProjectProfile(project.path,specification,proof)!;
        target.creationRules={...owned,revision};this.store.saveProjects(current);return {creationRulesHash:owned.hash,creationRevision:revision};
      }catch(error){
        const projectsAfterFailure=this.store.getProjects();
        const target=projectsAfterFailure.find(item=>item.id===project.id);
        const current=target?.creationRules;
        // A durable commit with a lost acknowledgement is already successful.
        if(current?.revision===revision&&!current.preparedHash&&current.hash===nextHash){assertInitialProjectRules(project.path,current);return {creationRulesHash:nextHash,creationRevision:revision};}
        let rollbackError: unknown;
        try { rollbackAssets?.(); } catch (cause) { rollbackError = cause; }
        if (target && current?.revision === undefined && current?.hash === proof.hash && current.preparedHash === nextHash) {
          try {
            try { assertInitialProjectRules(project.path, proof); }
            catch { restoreInitialProjectRules(project.path, { ...proof, hash: nextHash }, before); }
          } catch {
            throw new Error(`新建配置保存失败，项目规则已变化并已保留：${(error as Error).message}`, { cause: error });
          }
          if (rollbackAssets && !rollbackError) {
            // Only release the fence after both assets and rules were restored.
            target.creationRules = proof;
            this.store.saveProjects(projectsAfterFailure);
          }
        }
        if (rollbackError) throw new Error(`新建配置保存失败，视觉配置恢复未完成：${(rollbackError as Error).message}`, { cause: error });
        throw error;
      }
    }finally{release();}
  }

  finishCreation(projectPath:string,projectId:string,expectedRevision:string):void {
    finishCreationOwnership(this.store,projectPath,projectId,expectedRevision);
  }

  async delete(id: string): Promise<void> {
    await this.removeProject(id);
  }

  async deleteCompletely(id: string, expectedPath: string, runtime?: ProjectRemovalRuntime): Promise<void> {
    if (typeof expectedPath !== "string" || !expectedPath) {
      throw new Error(t("messages.projectRelocationChanged"));
    }
    await this.removeProject(id, expectedPath, runtime);
  }

  isTrashingDirectory(directory: string): boolean {
    return [...this.trashingPaths.values()].some(matches => matches(directory));
  }

  private async removeProject(id: string, expectedPath?: string, runtime?: ProjectRemovalRuntime): Promise<void> {
    // 托盘中隐藏的项目窗口也仍在使用项目。
    if (expectedPath === undefined && listOpenProjectIds().includes(id)) {
      throw new Error("This project is open in a window. Leave the project before removing it.");
    }
    if (this.deletingProjects.has(id)) throw new Error(t("messages.projectRemovalInProgress"));
    const project = readProjectsForMutation(this.store).find(p => p.id === id);
    if (expectedPath !== undefined && project?.path !== expectedPath) {
      throw new Error(t("messages.projectRelocationChanged"));
    }
    if (!project) return;

    this.deletingProjects.add(id);
    let releaseRuntime: (() => void) | undefined;
    let reservedPath: string | undefined;
    try {
      await ensureSessionManagerClass();
      const metadata = await import("./session-service");
      const checkHistory = () => {
        const projects = readProjectsForMutation(this.store);
        if (projects.find(p => p.id === id)?.path !== project.path) throw new Error(t("messages.projectRelocationChanged"));
        assertUnoccupiedProjectPath(projects, id, project.path);
        assertNoUnverifiedLegacyHistory(project.path);
        const plan = planProjectHistory({ projectPath: project.path });
        if (plan.owned.length) metadata.assertSessionMetadataWritable();
        return plan;
      };
      checkHistory();
      let moveProjectToTrash: (() => Promise<void>) | undefined;
      if (expectedPath !== undefined) {
        const target = getProjectTrashPath(project.path);
        const original = path.resolve(resolveHome(project.path));
        const matches = (directory: string) => containsPath(original, path.resolve(resolveHome(directory)))
          || containsPath(target, canonicalPolicyPath(resolveHome(directory), target));
        const assertIdle = () => {
          if (readProjectsForMutation(this.store).some(p => p.id !== id && matches(p.path))) {
            throw new Error(t("messages.projectRelocationOccupied"));
          }
          const active = new Set(listActiveChatProjectIds());
          if (active.has(id) || this.store.getProjects().some(p => active.has(p.id) && matches(p.path))) {
            throw new Error(t("project.deleteOpen"));
          }
          if (hasRunningProjectProcess(matches)) throw new Error(t("messages.projectTrashBusy"));
          runtime?.assertIdle(matches);
        };
        const assertUnchanged = () => {
          if (this.store.getProjects().find(p => p.id === id)?.path !== expectedPath ||
            getProjectTrashPath(project.path) !== target) {
            throw new Error(t("messages.projectRelocationChanged"));
          }
        };
        assertIdle();
        if (this.isTrashingDirectory(target) || [...this.trashingPaths.keys()].some(matches)) {
          throw new Error(t("messages.projectRemovalInProgress"));
        }
        this.trashingPaths.set(target, matches);
        reservedPath = target;
        releaseRuntime = runtime?.reserve(matches);
        assertUnchanged();
        assertIdle();
        await runtime?.releaseIdle(matches);
        await closeRunJsonWatchers(matches);
        assertUnchanged();
        assertIdle();
        moveProjectToTrash = async () => { assertUnchanged(); assertIdle(); await shell.trashItem(target); };
      }
      await withSessionCreationLock(async () => {
        const plan = checkHistory();
        if (listOpenProjectIds().includes(id) && expectedPath === undefined) throw new Error("Project still open");
        await moveProjectToTrash?.();
        // 附属容器先于其主记录回收；始终为每个会话逐项处理，不回收整个编码桶。
        const main = new Map(plan.owned.map(session => [session.file, session]));
        for (const source of [...plan.files.filter(file => !main.has(file)), ...main.keys()]) {
          const owner = main.get(source) ?? plan.owned.find(s => path.basename(source) === s.sessionId);
          if (!owner) throw new Error("Session ownership changed");
          const current = inspectProjectSession({ projectPath: project.path }, owner.sessionId);
          if (!current.ok || current.session.file !== owner.file) throw new Error("Session ownership changed");
          await shell.trashItem(source);
        }
        if (plan.owned.length) {
          const release = lockConfigDirectory(emHome());
          try { metadata.cleanupOwnedSessionMetadata(plan.owned); }
          finally { release(); }
        }
        const projects = readProjectsForMutation(this.store).filter(p => p.id !== id);
        this.store.saveProjects(projects);
      });
    } finally {
      releaseRuntime?.();
      if (reservedPath) this.trashingPaths.delete(reservedPath);
      this.deletingProjects.delete(id);
    }
  }

  get(id: string): (Project & { exists: boolean; canResumeCreation: boolean }) | undefined {
    const p = this.store.getProjects().find((p) => p.id === id);
    if (!p) return undefined;
    return { ...p, exists: hasProjectDirectory(p.path), canResumeCreation: Boolean(p.creationRules) };
  }

  async relocate(id: string, expectedPath: string, directory: string, assertIdle: (oldPath: string, newPath: string) => void) {
    const readTarget = () => {
      try {
        const path = fs.realpathSync(directory);
        const stat = fs.statSync(path);
        if (stat.isDirectory()) {
          fs.accessSync(path, fs.constants.R_OK | fs.constants.X_OK);
          return { path, stat };
        }
      } catch { /* report the selected directory as unavailable */ }
      throw new Error(t("messages.projectRelocationInvalidDirectory"));
    };
    const initial = readTarget();
    const target = initial.path;
    const check = (): void => {
      if (this.deletingProjects.has(id)) throw new Error(t("messages.projectRemovalInProgress"));
      const projects = readProjectsForMutation(this.store);
      const project = projects.find(item => item.id === id);
      if (project?.path !== expectedPath || hasProjectDirectory(expectedPath)) {
        throw new Error(t("messages.projectRelocationChanged"));
      }
      const selected = readTarget();
      if (selected.path !== target || selected.stat.dev !== initial.stat.dev || selected.stat.ino !== initial.stat.ino) {
        throw new Error(t("messages.projectRelocationInvalidDirectory"));
      }
      const occupied = (candidate: string) => {
        if (path.relative(candidate, target) === "") return true;
        try { return path.relative(fs.realpathSync(candidate), target) === ""; }
        catch { return false; }
      };
      const workspace = path.resolve(resolveHome(this.store.getSettings().defaultProjectDir || "~/MomentumProject"), "workspace");
      if (occupied(workspace) || projects.some(item => item.id !== id && occupied(item.path))) {
        throw new Error(t("messages.projectRelocationOccupied"));
      }
      assertIdle(expectedPath, target);
    };

    await ensureSessionManagerClass();
    return withSessionCreationLock(async () => {
      check();
      assertNoUnverifiedLegacyHistory(expectedPath);
      return relocateProjectSessions(id, expectedPath, target, () => {
        check();
        const updated = this.store.updateProject(id, { path: target });
        if (!updated) throw new Error(t("messages.projectRelocationChanged"));
        return { ...updated, exists: true };
      });
    });
  }

  /** 更新项目名称/路径，路径变更时自动迁移 SDK session 数据 */
  update(id: string, patch_: { name?: string; path?: string }): (Project & { exists: boolean }) | undefined {
    if (patch_.path !== undefined && this.deletingProjects.has(id)) {
      throw new Error(t("messages.projectRemovalInProgress"));
    }
    const projects = readProjectsForMutation(this.store);
    const project = projects.find(p => p.id === id);
    if (!project) return undefined;
    const patch = { ...patch_ };
    if (patch.path !== undefined) patch.path = path.resolve(resolveHome(patch.path));
    const commit = () => {
      const updated = this.store.updateProject(id, patch);
      if (!updated) throw new Error(t("messages.projectRelocationChanged"));
      return { ...updated, exists: fs.existsSync(updated.path) };
    };
    if (!patch.path || path.relative(project.path, patch.path) === "") return commit();
    assertUnoccupiedProjectPath(projects, id, project.path);
    assertUnoccupiedProjectPath(projects, id, patch.path);
    assertNoUnverifiedLegacyHistory(project.path);
    if (listActiveChatProjectIds().includes(id)) throw new Error(t("project.deleteOpen"));
    return relocateProjectSessions(id, project.path, patch.path, commit);
  }

  /** Check directory conflicts and locate an interrupted creation even without a renderer draft. */
  checkTargetDir(basePath: string, name: string, projectName?: string): {
    conflict: boolean;
    resumeProject?: { id: string; path: string; directoryName: string };
  } {
    if (/[\\/]/.test(name)) return { conflict: true }; // 名称含路径分隔符，create 必拒
    const base = path.resolve(resolveHome(basePath));
    const targetDir = path.resolve(base, name);
    if (projectName) {
      const matching = this.store.getProjects().filter(project => project.name === projectName &&
        path.relative(base, path.dirname(project.path)) === "" && fs.existsSync(project.path));
      const pending = matching.find(project => project.status === "setup" && project.creationRules?.preparedHash);
      // A provisional translation cannot select among same-name projects or override an occupied path.
      if (pending && matching.length > 1) return { conflict: true };
      if (pending && (path.relative(targetDir, pending.path) === "" || !fs.existsSync(targetDir))) return {
        conflict: true,
        resumeProject: { id: pending.id, path: pending.path, directoryName: path.basename(pending.path) },
      };
    }
    return { conflict: fs.existsSync(targetDir) && fs.readdirSync(targetDir).length > 0 };
  }

  /** 导入已有目录为项目（不复制 template，目录已存在） */
  import_(dirPath: string, options: { seedRules?: boolean } = {}): (Project & { exists: boolean; isNew: boolean; warning?:string }) {
    const raw = dirPath.trim();
    if (!raw) throw new Error("项目文件夹路径不能为空");
    const resolved = path.resolve(resolveHome(raw));
    const stat = fs.statSync(resolved, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) {
      throw new Error(`目标路径不存在或不是文件夹：${resolved}`);
    }

    let canonical = resolved;
    try {
      canonical = fs.realpathSync.native(resolved);
    } catch {
      canonical = resolved;
    }

    const pathKey = (value: string): string => {
      const abs = path.resolve(value);
      return process.platform === "win32" ? abs.toLowerCase() : abs;
    };

    // 禁止直接导入系统内部 workspace 目录（与 list() 的过滤口径保持一致）
    const settings = this.store.getSettings();
    const base = resolveHome(settings.defaultProjectDir || "~/MomentumProject");
    const workspaceDir = path.resolve(base, "workspace");
    if (pathKey(canonical) === pathKey(workspaceDir) || pathKey(resolved) === pathKey(workspaceDir)) {
      throw new Error("不能直接打开系统内部 workspace 目录");
    }

    const projects = readProjectsForMutation(this.store);
    const targetKeys = new Set([pathKey(resolved), pathKey(canonical)]);
    // 已有记录的：更新 lastOpenedAt 并返回（Windows 忽略大小写避免重复登记）
    const existing = projects.find((p) => {
      if (targetKeys.has(pathKey(p.path))) return true;
      try {
        return targetKeys.has(pathKey(fs.realpathSync.native(p.path)));
      } catch {
        return false;
      }
    });
    if (existing) {
      const updated = this.store.updateProject(existing.id, {});
      return { ...updated!, exists: true, isNew: false };
    }

    // 新目录：创建项目记录（不建目录、不复制模板）
    const project: Project = {
      id: randomUUID(),
      name: path.basename(canonical) || canonical,
      path: canonical,
      createdAt: new Date().toISOString(),
      lastOpenedAt: new Date().toISOString(),
      status: "setup",
      description: "",
    };
    projects.push(project);
    this.store.saveProjects(projects);
    let warning:string|undefined;
    if (options.seedRules === false) return { ...project, exists: true, isNew: true };
    try{const existingRules=discoverProjectRules(canonical);if(!existingRules.hasExisting)warning=initializeProjectRules(canonical,fs.readFileSync(path.join(this.templateDir,"AGENTS.md"),"utf8"),project.name);else warning=existingRules.warnings.join("\n") || undefined;}
    catch(error){warning=`项目已登记，默认规则未创建：${(error as Error).message}`;}
    if(warning)console.warn(warning);
    return { ...project, exists: true, isNew: true,...(warning?{warning}:{}) };
  }

  /** 不再登记按路径整桶删除的启动任务，也不修改 npm 包名。 */
  async rename(oldDir: string, newName: string): Promise<{ ok: boolean; error?: string }> {
    if (!newName.trim() || newName === "." || newName === ".." || /[\\/]/u.test(newName)) {
      return { ok: false, error: "Invalid project directory name" };
    }
    const source = path.resolve(oldDir);
    const target = path.join(path.dirname(source), newName);
    if (path.relative(source, target) === "") return { ok: false, error: "Project directory name did not change" };
    try {
      await ensureSessionManagerClass();
      return await withSessionCreationLock(async () => {
        const projects = readProjectsForMutation(this.store);
        const project = projects.find(p => path.relative(resolveHome(p.path), source) === "");
        if (!project || !fs.lstatSync(source, { throwIfNoEntry: false })?.isDirectory() || fs.lstatSync(target, { throwIfNoEntry: false })) {
          throw new Error(t("messages.projectRelocationChanged"));
        }
        assertUnoccupiedProjectPath(projects, project.id, source);
        assertUnoccupiedProjectPath(projects, project.id, target);
        if (projects.some(p => p.id !== project.id && containsPath(source, path.resolve(resolveHome(p.path))))) {
          throw new Error(t("messages.projectRelocationOccupied"));
        }
        if (listActiveChatProjectIds().includes(project.id) || hasRunningProjectProcess(cwd => containsPath(source, cwd))) {
          throw new Error(t("messages.projectTrashBusy"));
        }
        assertNoUnverifiedLegacyHistory(source);
        return relocateProjectSessions(project.id, source, target, () => {
          fs.renameSync(source, target);
          try {
            if (!this.store.updateProject(project.id, { name: newName, path: target })) throw new Error(t("messages.projectRelocationChanged"));
          } catch (error) {
            fs.renameSync(target, source);
            throw error;
          }
          return { ok: true };
        });
      });
    } catch (error) { return { ok: false, error: (error as Error).message }; }
  }

  private copyTemplate(targetDir: string, projectName: string): void {
    const exclude = new Set([".git", "node_modules", ".DS_Store", ".playwright-mcp", "temp"]);
    const entries = fs.readdirSync(this.templateDir);
    for (const entry of entries) {
      if (exclude.has(entry)) continue;
      const src = path.join(this.templateDir, entry);
      const dest = path.join(targetDir, entry);
      if (entry === "AGENTS.md") {
        const warning=initializeProjectRules(targetDir,fs.readFileSync(src,"utf8"),projectName,false);if(warning)console.warn(warning);
      } else if (entry === "README.md") {
        fs.writeFileSync(dest, fs.readFileSync(src, "utf8").replaceAll("{{PROJECT_NAME}}", () => projectName), "utf8");
      } else if (entry === "task.json") {
        fs.writeFileSync(dest, JSON.stringify({ project: projectName, description: "", tasks: [] }, null, 2) + "\n");
      } else if (fs.statSync(src).isDirectory()) {
        fs.cpSync(src, dest, { recursive: true });
      } else {
        fs.copyFileSync(src, dest);
      }
    }
    fs.mkdirSync(path.join(targetDir, "temp"), { recursive: true });
  }
}
