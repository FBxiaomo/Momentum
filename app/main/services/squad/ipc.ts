import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron";
import { lstatSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { squadFilter, squadProject, type SquadProject } from "../../../shared/squad";
import { emHome, resolveHome } from "../../utils/paths";
import type { AgentService } from "../agent-service";
import type { ProjectService } from "../project-service";
import { ensureSessionManagerClass, getPiSessionDir } from "../pi-session-dir";
import { getSessionDataHelpers } from "../pi-sdk";
import { broadcastDesktop } from "../ipc-broadcast";
import { isWorkspaceWindow } from "../window-manager";
import { SquadStore, type SquadBranch } from "./store";
import { SquadRuntime, type SquadNotifier } from "./runtime";
import { SquadMonitor } from "./monitor";
import { captureMaterials, MaterialSelection } from "./workspace";
import { isPrivateMlinCaller, isPrivateMlinHost } from "../mlin-runtime-ipc";
import type { SquadBackend } from "./models";
import type { SquadChange } from "../../../shared/squad";
import { pathHitsAny, protectedTargetsForMode } from "../permission/access-policy";
import { GroupWorkspaces } from "./group-workspace";
import { resolveGroupFile } from "./group-delivery";

export function registerSquadIpc(projects: Pick<ProjectService, "get"> & Partial<Pick<ProjectService, "list">>, agents: Pick<AgentService, "findActiveChat">,
  backend: () => Promise<SquadBackend> = async () => { throw Error("SQUAD_MODEL"); }, notifier?: SquadNotifier,
  projectBase: () => string = () => "~/MomentumProject") {
  // 同一份委派的多个检查只需分支上的消息 ID 和最后一条有效提问，不保留 SDK 会话或完整原文。
  const recent = new Map<string, { file: string; fingerprint: string; branch: SquadBranch }>();
  // 侧栏能委派非当前项目的会话，只接受已登记的项目 ID，绝不接收渲染端给出的文件路径。
  async function branch({ projectId, sessionId }: SquadProject): Promise<SquadBranch | null> {
    const Manager = await ensureSessionManagerClass();
    const project = projects.get(projectId);
    if (!project?.exists) return null;
    const root = path.resolve(resolveHome(project.path));
    const dir = getPiSessionDir(root);
    const live = agents.findActiveChat(sessionId);
    const current = live?.sessionId === sessionId && live.projectPath === root ? live.session?.sessionManager : undefined;
    const key = JSON.stringify([projectId, root, project.name, sessionId]);
    const cached = recent.get(key);
    if (current) recent.delete(key);
    const file = current?.getSessionFile() ?? Manager.findById(root, sessionId, dir);
    if (!file || path.resolve(path.dirname(file)) !== path.resolve(dir)) return null;
    const stat = lstatSync(file, { throwIfNoEntry: false, bigint: true });
    if (!stat?.isFile()) return null;
    const fingerprint = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
    if (!current && cached?.file === file && cached.fingerprint === fingerprint) return cached.branch;
    let manager = current;
    if (!manager) {
      // SDK.open 可能把旧会话迁移后写回。委派预览只能读快照，不能修改原记录。
      const [{ parseSessionEntries }, snapshot] = await Promise.all([getSessionDataHelpers(), readFile(file, "utf8")]);
      const after = lstatSync(file, { throwIfNoEntry: false, bigint: true });
      const latest = projects.get(projectId);
      if (!latest?.exists || latest.path !== project.path || !after?.isFile() || stat.ino !== after.ino ||
        stat.size !== after.size || stat.mtimeNs !== after.mtimeNs || stat.ctimeNs !== after.ctimeNs) return null;
      const entries = parseSessionEntries(snapshot);
      if (entries[0]?.type !== "session" || entries[0].id !== sessionId) return null;
      manager = Manager.inMemory(root, undefined, entries);
    }
    if (manager.getSessionId() !== sessionId) return null;
    const prompts = new Map<string, string>();
    let lastId: string | undefined;
    for (const entry of manager.getBranch()) {
      if (entry.type !== "message" || entry.message.role !== "user") continue;
      const content = entry.message.content;
      const text = typeof content === "string" ? content : content.map(part => part.type === "text" ? part.text : "").join("");
      const prompt = text.replace(/\[(?:Image|File)\s+#\d+:\s*[^\]]+\]/g, "").trim().slice(0, 4000);
      if (!prompt) continue;
      if (lastId) prompts.set(lastId, "");
      prompts.set(entry.id, prompt);
      lastId = entry.id;
    }
    const title = manager.getSessionName() || sessionId;
    const result = { label: project.name + " / " + title.slice(0,256), prompts, lastId };
    if (!current) {
      recent.set(key, { file, fingerprint, branch: result });
      if (recent.size > 4) recent.delete(recent.keys().next().value!);
    }
    return result;
  }
  const notify = (change: SquadChange) => {
    if (change.kind === "message" || change.kind === "preview") monitor.changed();
    broadcastDesktop("squad:changed", change, isWorkspaceWindow);
    if (change.kind === "task" || change.kind === "source") {
      broadcastDesktop("squad:changed", { kind: "attention" }, win => isPrivateMlinHost(win.webContents));
    }
  };
  const store = new SquadStore(path.join(emHome(), "squad", "local.sqlite"), branch, notify);
  const workspaces = new GroupWorkspaces(projects, projectBase);
  const runtime = new SquadRuntime(store, backend, notify, undefined, notifier, workspaces);
  const snapshots = new MaterialSelection();
  const owners = new WeakSet<BrowserWindow>();
  const monitor = new SquadMonitor(() => runtime.monitor());
  app.once("will-quit", () => { monitor.close(); runtime.close(); });

  const handle = (name: string, work: (input: unknown, win: BrowserWindow) => unknown) => {
    ipcMain.handle("squad:" + name, (event, input: unknown) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || !event.senderFrame || event.senderFrame !== event.sender.mainFrame || !isWorkspaceWindow(win)) {
        throw Error("SQUAD_FORBIDDEN");
      }
      return work(input, win);
    });
  };
  const page = z.int().min(0).max(1000000);
  handle("monitor", (_, win) => monitor.show(win));
  handle("prepare", payload => store.prepare(squadProject.parse(payload)));
  handle("commit", (payload, win) => runtime.commit(payload, (id, revision, ids) => snapshots.resolve(win.id, id, revision, ids)));
  handle("settings", () => store.ledger.settings());
  handle("catalog", () => runtime.catalog());
  handle("workspaces", () => workspaces.list());
  handle("open-workspace", async payload => {
    const directory = workspaces.resolve(z.string().regex(/^[a-f0-9]{64}$/).parse(payload));
    directory.ensure();
    if (await shell.openPath(directory.workspace.path)) throw Error("SQUAD_WORKSPACE");
  });
  const actionId = z.string().regex(/^[0-9a-f-]{36}:[0-9]{1,2}$/);
  handle("image", async (payload, win) => {
    const ref = z.union([z.object({ actionId }).strict(),
      z.object({ messageId: z.uuid(), index: z.int().min(0).max(5) }).strict()]).parse(payload);
    const file = "actionId" in ref ? store.ledger.actionFile(ref.actionId) : store.ledger.files(ref.messageId)[ref.index];
    if (!file) throw Error("SQUAD_FILE");
    const { groupImage } = await import("./group-image");
    const result = await groupImage(workspaces.resolve(file.workspace), file).catch(() => { throw Error("SQUAD_FILE"); });
    if (win.isDestroyed() || !isWorkspaceWindow(win)) throw Error("SQUAD_FORBIDDEN");
    return result;
  });
  handle("action-diff", async payload => {
    const id = actionId.parse(payload);
    if (!store.ledger.actionFile(id)) return null;
    return (await import("./group-file-tracker")).groupActionDiff(id);
  });
  handle("action-file", async (payload, win) => {
    const input = z.object({ actionId, action: z.enum(["preview", "reveal", "copy"]) }).strict().parse(payload);
    const file = store.ledger.actionFile(input.actionId);
    if (!file) throw Error("SQUAD_FILE");
    return useFile(win, file, input.action);
  });
  handle("file-action", async (payload, win) => {
    const { messageId, index, action } = z.object({ messageId: z.uuid(), index: z.int().min(0).max(5),
      action: z.enum(["preview", "reveal", "copy"]) }).strict().parse(payload);
    const file = store.ledger.files(messageId)[index];
    if (!file) throw Error("SQUAD_FILE");
    return useFile(win, file, action);
  });
  async function useFile(win: BrowserWindow, file: import("../../../shared/squad").GroupFile,
    action: import("../../../shared/squad").GroupFileAction) {
    const { absolute, previewable } = await resolveGroupFile(workspaces.resolve(file.workspace), file);
    if (win.isDestroyed() || !isWorkspaceWindow(win)) throw Error("SQUAD_FORBIDDEN");
    if (action === "copy") clipboard.writeText(absolute);
    else if (action === "reveal") shell.showItemInFolder(absolute);
    else if (!previewable || await shell.openPath(absolute)) throw Error("SQUAD_FILE");
  }
  handle("history", payload => {
    const query = z.object({ id: z.uuid(), page }).strict().parse(payload);
    return store.ledger.history(query.id, query.page);
  });
  handle("revisions", payload => {
    const query = z.object({ id: z.uuid(), page }).strict().parse(payload);
    return store.revisions(query.id, query.page);
  });
  handle("preview", payload => runtime.preview(z.uuid().parse(payload)));
  handle("recommend", payload => runtime.recommend(z.uuid().parse(payload)));
  handle("channels", () => runtime.channels());
  handle("artifact", payload => store.ledger.artifact(z.uuid().parse(payload)).content);
  handle("pick-materials", async (payload, win) => {
    const id = z.uuid().parse(payload);
    const task = await store.detail(id);
    const project = task?.source.kind === "project" ? projects.get(task.source.projectId) : undefined;
    if (!project?.exists || !task?.linked || task.status !== "open") throw Error("SQUAD_SOURCE");
    const root = path.resolve(resolveHome(project.path));
    const pick = await dialog.showOpenDialog(win, { defaultPath: root, properties: ["openFile", "multiSelections"] });
    if (pick.canceled) return [];
    const items = await captureMaterials(root, pick.filePaths).catch(() => { throw Error("SQUAD_MATERIAL"); });
    const latest = await store.detail(id);
    if (win.isDestroyed() || !isWorkspaceWindow(win) || !latest?.linked || latest.revision !== task.revision ||
      latest.status !== "open" || projects.get(project.id)?.path !== project.path) throw Error("SQUAD_SOURCE");
    if (!owners.has(win)) {
      owners.add(win);
      const owner = win.id;
      win.once("closed", () => snapshots.clear(owner));
      win.webContents.on("did-start-loading", () => snapshots.clear(owner));
    }
    snapshots.set(win.id, id, task.revision, items);
    return items;
  });
  ipcMain.handle("squad:mlin-pending", event => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || !event.senderFrame || event.senderFrame !== event.sender.mainFrame ||
      !isWorkspaceWindow(win) && !isPrivateMlinCaller(event)) throw Error("SQUAD_FORBIDDEN");
    return store.ledger.mlinPending();
  });
  handle("export", async (payload, win) => {
    const id = z.uuid().parse(payload);
    const { file, content } = store.ledger.artifact(id);
    const ext = path.extname(file.name).toLowerCase().slice(1);
    const pick = await dialog.showSaveDialog(win, { defaultPath: `Squad-${id.slice(0, 8)}-${file.name}`,
      filters: [{ name: "Squad", extensions: [ext] }] });
    if (pick.canceled || !pick.filePath || win.isDestroyed() || !isWorkspaceWindow(win)) return false;
    const cwd = process.cwd();
    if (!pick.filePath.toLowerCase().endsWith("." + ext) ||
      pathHitsAny(pick.filePath, protectedTargetsForMode("standard", cwd), cwd)) throw Error("SQUAD_EXPORT");
    try { await writeFile(pick.filePath, content, { flag: "wx", mode: 0o600 }); }
    catch { throw Error("SQUAD_EXPORT"); }
    return true;
  });
  handle("room", payload => runtime.room(page.parse(payload)));
  handle("questions", payload => {
    const input = z.object({ query: z.string().max(300), page }).strict().parse(payload);
    return store.questions(input.query, input.page);
  });
  handle("question-page", payload => store.questionPage(z.int().positive().parse(payload)));
  handle("tasks", payload => {
    const query = z.object({ page, filter: squadFilter, search: z.string().trim().max(160).optional() }).strict().parse(payload);
    return store.tasks(query.page, query.filter, query.search);
  });
  handle("detail", payload => store.detail(z.uuid().parse(payload)));
  handle("receipts", payload => store.receipts(squadProject.parse(payload)));
  handle("pending", () => store.pending());
  handle("linked-count", payload => {
    const { projectId, sessionId } = squadProject.partial({ sessionId: true }).parse(payload);
    return store.linkedCount(projectId, sessionId);
  });
  return runtime;
}
