import { record, traceFor } from "./services/diagnostic-log";
import { gitReadOnly } from "./services/project-history";
import { isHiddenMessage } from "../shared/continuation";
import { registerMemoryIpc } from "./services/memory/ipc";
import { writeMetric } from "./services/performance-metrics";
import { registerSquadIpc } from "./services/squad/ipc";
import { wechatController } from "./services/wechat-controller";
import { FORM_ASSIST_KINDS } from "../shared/form-assist";
import { FormAssistService } from "./services/form-assist-service";
import { composerDrafts as drafts } from "./services/composer-drafts";
import { readAttachmentPreview } from "./services/attachment-preview";
import { completePromptOptimization } from "./services/prompt-optimization";
import { generateBot } from "./services/mlin-bot";
import { botRequest } from "../shared/mlin-bot";
import { getActiveModel, getModelRuntime } from "./services/pi-init";
import type { ProjectDelivery, ProjectDeliveryPage } from "../shared/project-deliveries";
import { renderChatDiagram } from "./services/chat-diagram";
import { createChatHtmlPreview, releaseChatHtmlPreview } from "./services/chat-html-preview";
import { desk } from "./services/workbench";
import type { DeskAction } from "../shared/workbench";
import { registerHistoryIpc } from "./services/project-history-ipc";
import { registerGitCommitIpc } from "./services/git-commit-ipc";
import { registerGitPushIpc } from "./services/git-push-ipc";
import { findPiSessionFile } from "./services/pi-session";
import { registerMergeIpc } from "./services/git-merge-ipc";
import { registerGitMergeAiIpc } from "./services/git-merge-ai-ipc";
import { assertGitWorkspaceAvailable, reserveGitWorkspace } from "./services/git-workbench-reservations";
import { bindWorkspace, readWorkspaceBinding, resolveSessionWorkspacePath, workspaceLinkCount } from "./services/project-workspace-bindings";
import { locateWorkspace, prepareWorkspace, removeManagedWorkspace, inspectManagedWorkspace,previewBranchRemoval,deleteMergedBranch } from "./services/project-workspace-lifecycle";
import { withGitMutationLock } from "./services/git-commit-lock";
import { existingWorkspacePath as registeredWorkspacePath } from "./services/history-workspaces";
import { bundledWindowsToolchain, ensureGitBinary } from "./services/windows-toolchain";
import { checkpointDir, interruptedTasks } from "./services/task/checkpoint";
import { getPiSessionDir, ensureSessionManagerClass } from "./services/pi-session-dir";
import { undoRecordedChanges, getTurnFileChangeDetails, listTurnFileChanges } from "./services/turn-file-changes";
import { chatDelivery, handleChatFileClick } from "./services/chat-delivery";
import { chatFileLinkActions } from "../shared/chat-file-link";
import { isSafeSessionId } from "../shared/session-id";
import { saveCreationProjectAssets } from "./services/project-design";
import { saveUiLanguage, getUiLanguageState, t } from "./services/ui-language";
import { isUiLanguage } from "../shared/i18n/locale";
import { normalizeSeasonalMoments } from "../shared/seasonal-moments";
import { BrowserWindow, ipcMain, dialog, app, shell, clipboard } from "electron";
import p from "path";
import fs from "fs";
import { createProviderUsageService } from "./services/provider-usage";
import os from "os";
import { randomUUID } from "node:crypto";
import { ProjectService,creationSessionReady } from "./services/project-service";
import { FileService } from "./services/file-service";
import { AgentService, getDesignSessionIds, getPendingAskSnapshots, respondAsk } from "./services/agent-service";
import { Store } from "./services/store";
import { broadcast, broadcastDesktop } from "./services/ipc-broadcast";
import { getNativeConfig, setNativeRuntimeReadyNotifier } from "./services/native-config";
import { setSandboxDisabledProvider, resetSandboxState } from "./services/sandbox/manager";
import { probeEnvironment } from "./services/provisioning/probe";
import { createEnvironmentController } from "./services/provisioning/controller";
import { resetWindowsRuntimeProbe } from "./services/windows-runtime";
import { windowsDraftKey } from "./services/sandbox/windows-draft-prewarm";
import { refreshWindowsWorkerIdleTimers } from "./services/sandbox/windows-execution-manager";
import { WINDOWS_SANDBOX_ENABLED } from "../shared/windows-sandbox";
import { createWindowsDraftHandlers } from "./services/sandbox/windows-draft-ipc";
import { ownedSessionRows, sessionGuard, type SessionGuard } from "./services/session-permission-gate";
import { findUniqueSessionProject, sessionProjectPath, type ProjectSessionScope } from "./services/project-session-ownership";
import { getMlinWorkspaceDir, isMlinWorkspace } from "./services/mlin-service";
import { isPrivateMlinCaller } from "./services/mlin-runtime-ipc";
import { applySessionPermissionTransition } from "./services/session-permission-transition";
import { normalizePermissionMode } from "./services/permission/execution-context";
import { installDependencies, fixUserns } from "./services/provisioning/run";
import { IMAGE_MIME, resolveHome, nearestExistingDir, emHome } from "./utils/paths";
import { waitForUserEnv } from "./utils/user-path";
import { applyDockIcon } from "./utils/dock-icon";
import { isImagePath, PROJECT_IMAGE_MAX_BYTES } from "../shared/image-files";
import { z } from "zod";
import { guard, expectPayload, pathString, nonEmptyString } from "./ipc-validation";
import { execShell } from "./services/shell-service";
import { pathHitsAny, protectedCredentialPaths } from "./services/permission/access-policy";
import { backgroundShellRegistry } from "./services/background-shell/registry";
import { getRunningSummary, resolveParentSessionId, getOwnedSessionIds } from "./services/task/registry";
import { readShellLogTail } from "./services/shell-log";
import { getWindowProjectId, isProjectOpenInAnotherWindow, isWorkspaceWindow, listOpenProjectIds, setWindowActiveChat } from "./services/window-manager";
import { detectGit } from "./utils/git-detector";
import { detectNode } from "./utils/node-detector";
import { detectCodegraph } from "./utils/codegraph-detector";
import {
  scanSkills,
  readSkill,
  toggleSkill,
  writeManagedSkill,
  deleteSkill,
  importSkillFromUrl,
  importSkillFromDir,
} from "./services/skill-service";
import { getSkillStats } from "./services/skill-registry";
import { discoverAvailableExtensions, setPiExtensionApproved } from "./services/pi-extension-service";
import { answerPiExtensionPrompt, bindPiExtensionWindow } from "./services/pi-extension-ui";
import {
  scanMcpServers,
  toggleMcpServer,
  getMcpRequiredKeys,
  saveMcpServer,
  deleteMcpServer,
  getMcpServerConfig,
  getMcpConfigPath,
  parseMcpConfig,
  approveMcpServer,
  type McpServerConfig,
  type McpScope,
} from "./services/mcp-service";
import { getMcpStatus, reloadMcpTools, retryMcpServer, testMcpServer, loginMcpServer, logoutMcpServer } from "./services/mcp-runtime";
import {
  trackUpload,
  bindDesktopUploads,
  getUploadStats,
  cleanFiles,
  cleanAll,
} from "./services/upload-cache";
import {
  listSessions,
  listDesignSessions,
  getSessionMessages,
  openProjectSessionManager,
  forkSession,
  getSubagentMessages,
  autoNameSession,
  renameSession,
  deleteSession,
  getSessionInfo,
  togglePin,
  archiveSession,
  unarchiveSession,
  setLiveSessionLookup,
} from "./services/session-service";
import { readCache, writeClientCache, resetClientCache } from "./services/session-cache";
import { listIssues, addIssue, setStatus, updateIssue, deleteIssue } from "./services/issue-service";
import { getPins, setPins } from "./services/pin-service";
import type { IssueStatus } from "./services/issue-service";
import { detectRunnable, startProcess, stopProcess, restartProcess, getStatus, getRunningIds, hasRunningProjectProcess, checkPort, killPort, ensureRunJsonWatch, saveRunJson } from "./services/process-service";
import { networkService } from "./services/network-service";
import { migrationService, readIgnoreFileRaw, saveIgnoreFileRaw, DEFAULT_IGNORE_CONTENT } from "./services/migration-service";
import { registerTodoIpc } from "./services/todo-ipc";
import type { RemoteTerminalService } from "./services/remote-terminal-service";
import { mobileWebController, MOBILE_WEB_MIN_PORT, MOBILE_WEB_MAX_PORT } from "./services/mobile-web-service";
import { syncBridge } from "./services/bridge-channel";
import { discoverProviderModels } from "./services/provider-models";
import { testProvider } from "./services/provider-test";
import { resolveExistingDirectory } from "./services/launch-target";
import {
  getProviderAuthStatus,
  loginProvider,
  logoutProvider,
  respondAuthInput,
  cancelAuthLogin,
  openAuthUrl,
} from "./services/provider-auth";

import { predictionModelSchema, type PredictionSettings } from "../shared/composer-prediction";
import { registerPredictionIpc } from "./services/composer-prediction-ipc";
import { cancelBackgroundPrediction } from "./services/composer-prediction";

interface Services {
  projectService: ProjectService;
  fileService: FileService;
  agentService: AgentService;
  store: Store;
  remoteTerminalService: RemoteTerminalService;
}

export function registerIpcHandlers({ projectService, fileService, agentService, store, remoteTerminalService }: Services): () => boolean {
  const shellJobs = new Map<number, { id: string; root: string; controller: AbortController }>();
  const assertProjectAvailable = (directory: string) => {
    if (projectService.isTrashingDirectory(directory)) throw new Error(t("messages.projectRemovalInProgress"));
    assertGitWorkspaceAvailable(directory);
  };
  const lastRendererSummary = new WeakMap<object, number>();
  ipcMain.on("metrics:renderer", (event, input: unknown) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || !input || typeof input !== "object") return;
    const now = performance.now();
    if (now - (lastRendererSummary.get(event.sender) ?? -Infinity) < 1000) return;
    lastRendererSummary.set(event.sender, now);
    writeMetric("renderer_metrics", input as Record<string, unknown>);
  });
  ipcMain.handle("chat-diagram:render", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("预览仅可由主界面打开");
    return renderChatDiagram(expectPayload(z.string().max(32000), input));
  });
  ipcMain.handle("chat-html-preview:open", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("预览仅可由主界面打开");
    return createChatHtmlPreview(event.sender.id, expectPayload(z.string().max(512 * 1024), input));
  });
  ipcMain.handle("chat-html-preview:close", (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    releaseChatHtmlPreview(event.sender.id, expectPayload(z.string().max(128), input));
  });
  const botJobs = new Map<number, { id: string; controller: AbortController }>();
  ipcMain.handle("mlin:generate-bot", async (event, input: unknown) => {
    const sender = event.sender;
    if (event.senderFrame !== sender.mainFrame) throw new Error("BOT_UNAVAILABLE");
    const request = botRequest.parse(input);
    const senderId = sender.id;
    if (botJobs.has(senderId)) throw new Error("BOT_BUSY");
    const controller = new AbortController();
    const abort = () => controller.abort();
    botJobs.set(senderId, { id: request.requestId, controller });
    sender.once("destroyed", abort);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90000)]);
      const runtime = await getModelRuntime(store);
      const provider = store.getSettings().apiProviders?.current;
      const model = request.model && provider ? runtime.getModel(provider, request.model) : await getActiveModel(store);
      if (!model) throw new Error("BOT_NO_MODEL");
      return await generateBot(runtime, model, request, signal);
    } finally {
      sender.removeListener("destroyed", abort);
      if (botJobs.get(senderId)?.controller === controller) botJobs.delete(senderId);
    }
  });
  ipcMain.handle("mlin:cancel-bot", (event, id: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const job = botJobs.get(event.sender.id);
    if (job && job.id === id) {
      job.controller.abort();
      botJobs.delete(event.sender.id);
    }
  });
  registerPredictionIpc(agentService, store);
  const optimizers = new Map<number, { id: string; controller: AbortController }>();
  ipcMain.handle("agent:optimize-prompt", async (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("仅桌面输入栏可优化提示词");
    const { requestId, prompt, model, provider: requestedProvider, thinkingLevel } = z.object({
      provider: z.string().min(1).optional(), requestId: z.uuid(), prompt: z.string().trim().min(1).max(40000), model: z.string().max(240).optional(),
      thinkingLevel: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]),
    }).strict().parse(input);
    const sender = event.sender;
    if (optimizers.has(sender.id)) throw new Error("提示词正在优化");
    const controller = new AbortController();
    const abort = () => controller.abort();
    const senderId = sender.id;
    optimizers.set(senderId, { id: requestId, controller });
    sender.once("destroyed", abort);
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
      const runtime = await getModelRuntime(store);
      const provider = requestedProvider ?? store.getSettings().apiProviders?.current;
      const selection = provider && model ? runtime.getModel(provider, model) : null;
      const chosen = requestedProvider ? selection : selection ?? await getActiveModel(store);
      if (!chosen) throw new Error("请先配置模型");
      return await completePromptOptimization(runtime, chosen, prompt, thinkingLevel, signal);
    } finally {
      sender.removeListener("destroyed", abort);
      optimizers.delete(senderId);
    }
  });
  ipcMain.handle("agent:cancel-prompt-optimization", (event, id: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) return;
    const item = optimizers.get(event.sender.id);
    if (item && item.id === id) item.controller.abort();
  });
  const newDraftKey = z.string().regex(/^(?:workspace|project:.+)$/u);
  const sessionDraftKey = z.string().regex(/^session:.+$/u);
  const draftKey = z.union([newDraftKey, sessionDraftKey]);
  ipcMain.handle("composer-draft:read", (event, input: unknown) => {
    const key = draftKey.parse(input);
    return key.startsWith("session:") ? sessionCall(event, key.slice(8), () => drafts.read(key)) : drafts.read(key);
  });
  ipcMain.handle("composer-draft:save", (_event, payload: unknown) => {
    const { key, text } = z.object({ key: draftKey, text: z.string() }).parse(payload);
    return key.startsWith("session:") ? sessionCall(_event, key.slice(8), () => drafts.save(key, text)) : drafts.save(key, text);
  });
  ipcMain.handle("composer-draft:move", (_event, payload: unknown) => {
    const { from, to } = z.object({ from: newDraftKey, to: sessionDraftKey }).parse(payload);
    return sessionCall(_event, to.slice(8), () => drafts.move(from, to));
  });

  const accountUsage = createProviderUsageService({
    providers: () => store.getSettings().apiProviders,
    snapshotFile: p.join(emHome(), "usage-snapshots.json"),
    codex: async force => (await import("./services/codex-usage")).fetchCodexQuota(store, {force}),
    auth: async config => {
      if (config.presetId === "openai-codex") {
        const auth = (await import("./services/codex-usage")).readCodexQuotaAuth(store, true);
        return auth ? {token:auth.access,type:"oauth",accountId:auth.accountId,subject:auth.subject} : undefined;
      }
      const repository = await getNativeConfig(store);
      if (config.presetId === "github-copilot" && config.authType === "oauth") {
        // The user-entitlement API takes the original GitHub token, not Copilot's short-lived inference token.
        const credentials = JSON.parse(fs.readFileSync(repository.files.auth, "utf8")) as Record<string, {type?: string; refresh?: string; enterpriseUrl?: string}>;
        const credential = credentials[config.id];
        return credential?.type === "oauth" && typeof credential.refresh === "string"
          ? { token: credential.refresh, type: "oauth", enterpriseUrl: credential.enterpriseUrl } : undefined;
      }
      const runtime = await repository.getRuntime();
      const resolved = await runtime.getAuth(config.id);
      return resolved?.auth.apiKey ? {token:resolved.auth.apiKey,type:config.authType === "oauth" ? "oauth" : "api_key"} : undefined;
    },
  });
  const forgetAccountUsage = (providerId: string) => {
    accountUsage.forget(providerId);
    for (const config of Object.values(store.getSettings().apiProviders?.configs ?? {})) {
      if (config.presetId === providerId && config.id !== providerId) accountUsage.forget(config.id);
    }
  };
  ipcMain.handle("provider:usage", async (_e, input: unknown) => {
    const request = input as {providerId?: unknown; force?: unknown; cachedOnly?: unknown} | undefined;
    if (!request || typeof request.providerId !== "string") return {ok:false,reason:"unsupported"};
    return accountUsage.query(request.providerId, request.force === true, request.cachedOnly === true);
  });
  registerMemoryIpc(agentService.memory, desktopSession);
  const squad = registerSquadIpc(projectService, agentService, async () => {
    const repository = await getNativeConfig(store);
    const runtime = await repository.getRuntime();
    const revision = repository.modelConfigRevision();
    return { runtime, current: () => revision === repository.modelConfigRevision() };
  }, {
    channels: () => ({ wechat: wechatController.squadTarget() }),
    wechat: (key, delivered) => wechatController.notifySquad(key, t(delivered ? "squad.wechatDelivered" : "squad.wechatNeedsInput")),
  }, () => store.getSettings().defaultProjectDir || "~/MomentumProject");
  const formAssist = new FormAssistService(async () => {
    const repository = await getNativeConfig(store);
    const runtime = await repository.getRuntime();
    return { runtime, model: repository.getDefaultModel() };
  });
  const formOwners = new Set<number>();
  const formRequest = z.object({ requestId: z.string().uuid(), kind: z.enum(FORM_ASSIST_KINDS), prompt: z.string().min(1).max(20_000) });
  ipcMain.handle("agent:form-assist", (event, payload) => {
    const request = formRequest.parse(payload);
    const sender = event.sender;
    if (sender.isDestroyed()) throw new Error("Form request owner is closed");
    if (!formOwners.has(sender.id)) {
      formOwners.add(sender.id);
      sender.once("destroyed", () => { formAssist.cancelOwner(sender.id); formOwners.delete(sender.id); });
    }
    return formAssist.run(sender.id, request);
  });
  ipcMain.handle("agent:cancel-form-assist", (event, payload) => {
    const { requestId } = z.object({ requestId: z.string().uuid() }).parse(payload);
    formAssist.cancel(event.sender.id, requestId);
  });
  app.once("before-quit", () => formAssist.dispose());
  /**
   * file:* / shell 日志通道的可信根解析：目标路径必须落在某个已登记项目根之内
   * （`~/.ssh/id_rsa`、`/etc/passwd`、`~/Documents/../.ssh/id_rsa` 均无项目根包含 → 拒绝）。
   * 返回包含目标的项目根（baseDir），找不到返回 null。
   */
  const projectRootContaining = (target: string | undefined): string | null => {
    const t = target || "";
    const abs = p.resolve(resolveHome(t));
    for (const proj of projectService.list()) {
      const base = p.resolve(resolveHome(proj.path));
      if (abs === base || abs.startsWith(base + p.sep)) return base;
    }
    return null;
  };

  const sandboxDraft = createWindowsDraftHandlers({
    projectRootContaining,
    deferProjectPrewarm: root => projectService.list().some(project => p.resolve(project.path) === root && project.creationKind === "blank"),
    defaultMode: () => store.getSettings().chatPermissionMode,
    sessionMode: sessionId => readCache(sessionId)?.permissionMode,
    hasSessionPrewarm: sessionId => agentService.hasSandboxPrewarm(sessionId),
  });
  ipcMain.handle("sandbox:prepare-draft", async (event, input: unknown) => {
    const { projectPath, sessionId } = expectPayload(z.object({ projectPath: pathString, sessionId: z.string().optional() }), input);
    if (sessionId && !sessionId.startsWith("__new_")) (await desktopSession(event, sessionId, projectPath)).guard();
    else desktopScope(event, projectPath);
    return sandboxDraft.prepare(event.sender, input);
  });
  ipcMain.handle("sandbox:cancel-draft", (event, input: unknown) => sandboxDraft.cancel(event.sender, input));

  // 沙盒「关闭运行」开关的读取器接线：用注入的读取函数而非缓存字段，设置一改即生效
  // （Linux 兜底通道，见 sandbox/manager.isSandboxBypassed 的政策说明）
  setSandboxDisabledProvider(() => Boolean(store.getSettings().sandboxDisabled));

  // 改名分流的活会话读取器接线：在内存里有 AgentSession 的会话走 SDK setSessionName（能拿事件），
  // 没打开的会话直写文件（见 session-service.renameSession）
  setLiveSessionLookup((sessionId) => agentService.findActiveChat(sessionId)?.session ?? null);

  // dialog:*
  /**
   * 目录选择器（「打开项目」浏览文件夹 / 新建项目选目录 / 设备传输与迁移选目录共用）：
   * 默认落在「项目目录」——设置项 defaultProjectDir，默认 ~/MomentumProject。
   *
   * 平台差异（依据 Electron 官方 dialog 文档 + main 进程既有工具）：
   * - defaultPath 必须是**绝对路径**，`~` 不会被解析 → 走 resolveHome（os.homedir() + path.join；
   *   Windows 下 HOME 环境变量不可靠，且分隔符由 path.join 给成 `\`）
   * - defaultPath 指向不存在的目录时官方未定义兜底行为 → 先上溯到最近真实存在的目录；
   *   项目目录在用户还没建过项目时并不存在（首次创建项目时才 mkdir），不能直接传
   * - `createDirectory` 仅 macOS 生效（官方标注 macOS 专属）；Windows/Linux 的原生目录选择器
   *   本身就能新建文件夹，无需额外属性
   * - Linux 若走 portal 文件选择器且后端版本 < 4，defaultPath 不生效（官方明示限制）
   */
  ipcMain.handle("dialog:openDirectory", async (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return null;
    const result = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
      title: t("dialogs.selectProjectDirectory"),
      defaultPath: nearestExistingDir(store.getSettings().defaultProjectDir),
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });

  // win:* — Windows 自绘窗口按钮控制
  ipcMain.handle("win:minimize", (e) => { BrowserWindow.fromWebContents(e.sender)?.minimize(); });
  ipcMain.handle("win:maximize", (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    if (w.isMaximized()) w.unmaximize(); else w.maximize();
  });
  ipcMain.handle("win:close", (e) => { BrowserWindow.fromWebContents(e.sender)?.close(); });
  ipcMain.handle("win:isMaximized", (e) => BrowserWindow.fromWebContents(e.sender)?.isMaximized() ?? false);

  // project:*
  ipcMain.handle("project:list", () => projectService.list());
  ipcMain.handle("project:create", (_e, opts) => projectService.create(opts));
  ipcMain.handle("project:check-dir", (_e, { dir, name, projectName }: { dir: string; name: string; projectName?: string }) => projectService.checkTargetDir(dir, name, projectName));
  // 所有窗口当前打开的项目 id（hash 路由 #/project/{id}）——正被任何窗口打开的项目禁止删除
  ipcMain.handle("project:opened-in-windows", () => {
    return listOpenProjectIds();
  });
  const activeChatReport = z.object({ route: nonEmptyString.max(256).optional(), projectId: nonEmptyString.max(256).nullable() });
  ipcMain.on("project:active-chat", (event, input: unknown) => {
    record("project.open", undefined, event.sender.id);
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
    const window = BrowserWindow.fromWebContents(event.sender);
    const report = activeChatReport.safeParse(input);
    if (window && report.success) setWindowActiveChat(window, report.data.route, report.data.projectId);
  });
  ipcMain.handle("project:delete", async (_e, { id }) => {
    await projectService.delete(id);
    squad.detach(id);
  });
  ipcMain.handle("project:delete-completely", async (_e, { id, expectedPath }) => {
    await projectService.deleteCompletely(id, expectedPath, {
      reserve: matches => agentService.reserveProjectRemoval(matches),
      assertIdle: matches => {
        if (agentService.hasRunningProjectWork(matches) || [...shellJobs.values()].some(job => matches(job.root))) {
          throw new Error(t("messages.projectTrashBusy"));
        }
      },
      releaseIdle: matches => agentService.releaseIdleProjectChats(matches),
    });
    squad.detach(id);
  });
  ipcMain.handle("project:get", (_e, { id }) => projectService.get(id));
  ipcMain.handle("project:update", (_e, { id, patch }) => projectService.update(id, patch));
  ipcMain.handle("project:relocate", async (event, payload: unknown) => {
    const { id } = expectPayload(z.object({ id: nonEmptyString.max(256) }), payload);
    const project = projectService.get(id);
    if (!project || project.exists) throw new Error(t("messages.projectRelocationChanged"));
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) throw new Error(t("messages.projectRelocationChanged"));
    const result = await dialog.showOpenDialog(window, {
      properties: ["openDirectory"],
      title: t("ui.ProjectPage.relocateProject"),
      defaultPath: nearestExistingDir(p.dirname(project.path)) ?? nearestExistingDir(store.getSettings().defaultProjectDir),
    });
    const directory = result.filePaths[0];
    if (result.canceled || !directory || window.isDestroyed()) return null;

    agentService.memory.frontActivity();
    try {
      return await projectService.relocate(id, project.path, directory, (oldPath, newPath) => {
        const matches = (candidate: string) => pathHitsAny(candidate, [oldPath, newPath], oldPath);
        if (isProjectOpenInAnotherWindow(id, window.id)) throw new Error(t("messages.projectRelocationOpenElsewhere"));
        if (agentService.hasProjectWork(matches) || hasRunningProjectProcess(matches)) {
          throw new Error(t("messages.projectRelocationBusy"));
        }
        agentService.memory.frontActivity();
      });
    } finally {
      agentService.memory.frontIdle();
    }
  });
  ipcMain.handle("project:import", guard(z.object({ dirPath: pathString }).loose(), (data) => {
    return projectService.import_(data.dirPath);
  }));
  ipcMain.handle("project:inspect-drop", guard(z.object({ paths: z.array(pathString).max(64) }).loose(), (data) => {
    for (const candidate of data.paths) {
      const directory = resolveExistingDirectory(candidate);
      if (directory) return { directory };
    }
    return {};
  }));

  // project:rename-exec — 委托 projectService.rename() + 进度事件 + relaunch
  ipcMain.handle("project:rename-exec", async (_e, { oldPath, newName }: { oldPath: string; newName: string }) => {
    const oldDir = p.resolve(oldPath);

    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) win.webContents.send("agent:rename-progress", { phase: "copying" });
    });

    const result = await projectService.rename(oldDir, newName);
    if (!result.ok) return result;

    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) win.webContents.send("agent:rename-progress", { phase: "finalizing" });
    });

    app.relaunch();
    app.quit();

    return { ok: true };
  });

  // file:*（目标路径必须在项目根内——见 projectRootContaining；FileService 内部再做一次 baseDir 包含校验）
  // 1.7：参数经 zod 运行时校验——畸形 payload（非字符串路径/缺字段）返回明确错误而非静默失败
  const chatFileQuery = z.object({ project: pathString, path: pathString, sessionId:z.string().refine(isSafeSessionId).optional() });
  const chatLinkQuery = chatFileQuery.extend({ action: z.enum(chatFileLinkActions).optional() });
  const deliveryQuery = chatFileQuery.extend({ action: z.enum(["inspect", "open", "reveal"]) });
  const chatWorkspaceRoot = (event: Electron.IpcMainInvokeEvent, requested: string) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (!owner || owner.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
    const id = getWindowProjectId(owner.id);
    const project = id ? projectService.get(id) : undefined;
    if (!project?.exists) return null;
    const root = p.resolve(resolveHome(project.path));
    return root === p.resolve(resolveHome(requested)) ? root : null;
  };
  // Read-only preview capabilities are exact, scoped to this window/project and revalidated
  // against the immutable session binding. Never register a sibling as another project.
  const previewGrants=new WeakMap<Electron.WebContents,Map<string,{owner:string;sid:string;expires:number}>>();
  function rememberPreview(event:Electron.IpcMainInvokeEvent,owner:string,sid:string|undefined,root:string,file:string){
    if(!sid||!p.relative(owner,root))return;
    const grants=previewGrants.get(event.sender)??new Map();if(grants.size>=32)grants.delete(grants.keys().next().value!);
    grants.set(p.resolve(file),{owner,sid,expires:Date.now()+300_000});previewGrants.set(event.sender,grants);
  }
  async function previewReadRoot(event:Electron.IpcMainInvokeEvent,file:string){
    const grant=previewGrants.get(event.sender)?.get(p.resolve(file));
    if (!grant) {
      const root = projectRootContaining(file);
      return root && chatWorkspaceRoot(event, root);
    }
    if (grant.expires < Date.now() || !chatWorkspaceRoot(event, grant.owner)) return null;
    try {
      const { guard } = await desktopSession(event, grant.sid, grant.owner);
      const root = await resolveSessionWorkspacePath(grant.owner, grant.sid);
      guard();
      return root;
    } catch { return null; }
  }
  ipcMain.handle("file:chatDelivery", async(event, payload: unknown) => {
    const input=expectPayload(deliveryQuery,payload),owner=chatWorkspaceRoot(event,input.project);if(!owner)return null;
    const session = input.sessionId && await desktopSession(event, input.sessionId, owner);
    const root=await resolveSessionWorkspacePath(owner,input.sessionId);
    if(!chatWorkspaceRoot(event,input.project))return null;
    if (session) session.guard();
    const result=await chatDelivery(root,input.path,input.action,fileService,shell);
    if(result&&input.action==="inspect")rememberPreview(event,owner,input.sessionId,root,result.path);
    return result;
  });
  ipcMain.handle("file:openChatFileLink", async(event, payload: unknown) => {
    const input=expectPayload(chatLinkQuery,payload),owner=chatWorkspaceRoot(event,input.project);if(!owner)return null;
    const session = input.sessionId && await desktopSession(event, input.sessionId, owner);
    const root=await resolveSessionWorkspacePath(owner,input.sessionId);
    if(!chatWorkspaceRoot(event,input.project))return null;
    if (session) session.guard();
    const result=await handleChatFileClick(root,input.path,fileService,shell,input.action);
    if(result?.kind==="preview")rememberPreview(event,owner,input.sessionId,root,result.path);
    return result;
  });
  function fileAccess(event: Electron.IpcMainInvokeEvent, target: string) {
    const root = projectRootContaining(target);
    if (!root) throw Error("项目不可用");
    const { check } = desktopScope(event, root);
    return { root, check };
  }
  ipcMain.handle("file:readTree", async (event, input) => {
    const { dirPath } = expectPayload(z.object({ dirPath: pathString }), input);
    const { root, check } = fileAccess(event, dirPath);
    const tree = await fileService.readTree(root, dirPath);
    check();
    return tree;
  });
  ipcMain.handle("file:previewDocument",async(event,payload:unknown)=>{
    const {filePath}=expectPayload(z.object({filePath:pathString}),payload);
    return fileService.previewDocument(await previewReadRoot(event,filePath),filePath);
  });
  ipcMain.handle("file:readContent",async(event,payload:unknown)=>{
    const {filePath,textOnly}=expectPayload(z.object({filePath:pathString,textOnly:z.boolean().optional()}),payload);
    return fileService.readContent(await previewReadRoot(event,filePath),filePath,textOnly);
  });
  ipcMain.handle("file:writeContent", (event, input) => {
    const data = expectPayload(z.object({ filePath: pathString, content: z.string(), expectedHash: z.string().regex(/^[a-f0-9]{64}$/) }), input);
    const { root, check } = fileAccess(event, data.filePath);
    return fileService.writeContent(root, data.filePath, data.content, data.expectedHash, check);
  });
  ipcMain.handle("file:createFile", (event, input) => {
    const data = expectPayload(z.object({ filePath: pathString, content: z.string().optional() }), input);
    const { root, check } = fileAccess(event, data.filePath);
    return fileService.createFile(root, data.filePath, data.content ?? "", check);
  });
  ipcMain.handle("file:createFolder", (event, input) => {
    const { dirPath } = expectPayload(z.object({ dirPath: pathString }), input);
    return fileService.createFolder(fileAccess(event, dirPath).root, dirPath);
  });

  registerTodoIpc(ipcMain, () => store.getSettings().defaultProjectDir || "~/MomentumProject");

  // 路由是窗口的项目身份。侧栏跨项目列摘要和管理标题，不能借此取得正文、缓存或工具权限。
  const sidebar = new WeakMap<Electron.WebContents, Map<string, ProjectSessionScope>>();
  const routes = new WeakMap<Electron.WebContents, { id?: string; revision: number }>();
  function windowRoute(sender: Electron.WebContents, windowId: number) {
    const known = routes.get(sender);
    if (known) return known;
    const state = { id: getWindowProjectId(windowId), revision: 0 };
    const invalidate = () => {
      state.id = getWindowProjectId(windowId);
      state.revision++;
      sidebar.delete(sender);
    };
    // window-manager 先同步路由。A → B → A 后旧请求也不能重新生效。
    sender.on("did-navigate", invalidate);
    sender.on("did-navigate-in-page", (_event, _url, main) => {
      if (main && state.id !== getWindowProjectId(windowId)) invalidate();
    });
    routes.set(sender, state);
    return state;
  }
  function desktopScope(event: Electron.IpcMainInvokeEvent, requested?: string, summary = false) {
    const sender = event.sender, win = BrowserWindow.fromWebContents(sender);
    if (!win || !event.senderFrame || event.senderFrame !== sender.mainFrame) throw Error("会话不可用");
    const state = windowRoute(sender, win.id);
    const revision = state.revision;
    const route = getWindowProjectId(win.id);
    const privateHost = isPrivateMlinCaller(event);
    const root = requested === undefined ? undefined : sessionProjectPath(pathString.parse(requested));
    const workspace = () => p.resolve(resolveHome(store.getSettings().defaultProjectDir || "~/MomentumProject"), "workspace");
    let scope: ProjectSessionScope;
    if (privateHost || isMlinWorkspace(root)) {
      scope = { projectPath: getMlinWorkspaceDir() };
    } else {
      const projectId = summary && root && root !== workspace()
        ? projectService.list().find(row => row.exists && sessionProjectPath(row.path) === root)?.id
        : route;
      const project = projectId ? projectService.get(projectId) : undefined;
      scope = project ? { projectId, projectPath: sessionProjectPath(project.path) } : { projectPath: workspace() };
    }
    const check = () => {
      if (win.isDestroyed() || sender.isDestroyed() || !event.senderFrame || event.senderFrame !== sender.mainFrame
        || state.revision !== revision || getWindowProjectId(win.id) !== route || (privateHost ? !isPrivateMlinCaller(event) : !isWorkspaceWindow(win))
        || (root !== undefined && root !== scope.projectPath)) throw Error("会话不可用");
      if (scope.projectId) {
        const current = projectService.get(scope.projectId);
        if (!current?.exists || sessionProjectPath(current.path) !== scope.projectPath) throw Error("会话不可用");
      } else if (!isMlinWorkspace(scope.projectPath) && (route || scope.projectPath !== workspace())) {
        throw Error("会话不可用");
      }
    };
    check();
    return { scope, check };
  }

  async function desktopSession(event: Electron.IpcMainInvokeEvent, id: string, requested?: string, manage = false): Promise<ProjectSessionScope & { guard: SessionGuard }> {
    if (typeof id !== "string" || !isSafeSessionId(id)) throw Error("会话不可用");
    const granted = manage && sidebar.get(event.sender)?.get(id);
    const context = desktopScope(event, requested ?? (granted ? granted.projectPath : undefined), !!granted);
    if (granted && (granted.projectId !== context.scope.projectId || granted.projectPath !== context.scope.projectPath)) {
      throw Error("会话不可用");
    }
    // 主窗口也可打开 Mlin 标签。仅 Mlin 自己的会话能用该空间，专用窗口不能切到普通项目。
    if (requested === undefined && !granted && !isMlinWorkspace(context.scope.projectPath)) {
      await ensureSessionManagerClass();
      context.check();
      const live = agentService.findActiveChat(id);
      if (isMlinWorkspace(live?.projectPath ?? findUniqueSessionProject(id))) {
        return desktopSession(event, id, getMlinWorkspaceDir());
      }
    }
    const guard = await sessionGuard(context.scope, id, () => agentService.findActiveChat(id), context.check, true);
    return { ...context.scope, guard };
  }

  async function sessionCall<T>(event: Electron.IpcMainInvokeEvent, id: string, action: (check: SessionGuard, root: string) => T,
    requested?: string, manage = false) {
    const { guard, projectPath } = await desktopSession(event, id, requested, manage);
    guard();
    return action(guard, projectPath);
  }

  async function sessionList(event: Electron.IpcMainInvokeEvent, requested: string, includePreview?: boolean, design = false) {
    const { scope, check } = desktopScope(event, requested, includePreview === false);
    await ensureSessionManagerClass();
    check();
    const rows = design ? await listDesignSessions(scope.projectPath) : await listSessions(scope.projectPath, { includePreview });
    check();
    const owned = ownedSessionRows(scope, rows, id => agentService.findActiveChat(id));
    if (includePreview === false && scope.projectId) {
      const grants = sidebar.get(event.sender) ?? new Map<string, ProjectSessionScope>();
      for (const [id, previous] of grants) if (previous.projectId === scope.projectId) grants.delete(id);
      for (const item of owned) grants.set(item.sessionId, scope);
      sidebar.set(event.sender, grants);
    }
    return owned;
  }

  // agent:*
  ipcMain.handle("agent:runWorker", (event, { projectPath, prompt }) => {
    desktopScope(event, projectPath);
    bindPiExtensionWindow(projectPath, event.sender.id);
    return agentService.runWorker(projectPath, prompt, BrowserWindow.fromWebContents(event.sender) ?? undefined);
  });
  ipcMain.handle("agent:abort", async (_e, { runId, clearQueue, rewind, allowContinue }) => {
    // 打断（chat 与 worker 统一处理）：abort 当前回合，保留会话/run 注册表。
    // clearQueue（停止按钮 / 重发前兜底）丢弃未投递的插话；rewind（仅停止按钮）在本轮
    // 无产出时把分支退回本轮起点，让该消息退出上下文；返回 rewound 供页面同步裁剪气泡
    const owner = agentService.desktopRunOwner(runId);
    if (!owner) return { rewound: false };
    if ("sessionId" in owner) (await desktopSession(_e, owner.sessionId, owner.projectPath)).guard();
    else desktopScope(_e, owner.projectPath);
    if (agentService.desktopRunOwner(runId) !== owner) throw Error("任务已变更");
    const result = await agentService.abort(runId, { clearQueue: clearQueue === true, rewind: rewind === true, allowContinue: allowContinue === true });
    if (result.rewound) {
      broadcastDesktop("squad:changed", { kind: "source" });
      void squad.recheck();
    }
    return result;
  });
  // 按节点撤回（编辑消息/重新生成用）：不依赖运行中的回合，返回 {ok,promptEntryId?} | {ok:false,error}
  // ——非法目标/回合进行中/压缩中都是明确错误（error 文案可直接给用户看），且不改动会话状态
  // target="prompt"：把传入条目当「某条回答」，由主进程沿 parentId 定位所属提问并撤回它，
  // 返回 promptEntryId 供渲染层找到那条提问气泡复用重发
  ipcMain.handle("agent:rewindToNode", async (_e, { sessionId, entryId, target, projectPath }: { sessionId: string; entryId: string; target?: "entry" | "prompt"; projectPath?: string }) => {
    (await desktopSession(_e, sessionId, projectPath)).guard();
    const result = await agentService.rewindToNode(sessionId, entryId, { target, projectPath });
    if (result.ok) {
      broadcastDesktop("squad:changed", { kind: "source" });
      void squad.recheck(sessionId);
    }
    return result;
  });
  // 单条消息移出/恢复模型上下文（轻档）：只摘掉这一条，不动分支、不影响它之后的对话
  // ——与 agent:rewindToNode 的级联撤回是轻/重两档。inContext=false 移出、true 用原内容恢复
  // （撤销），两者都返回 {ok} | {ok:false,error}，error 文案可直接给用户看且不改动会话状态
  ipcMain.handle("agent:setEntryInContext", async (_e, { sessionId, entryId, inContext, projectPath }: { sessionId: string; entryId: string; inContext: boolean; projectPath?: string }) => {
    (await desktopSession(_e, sessionId, projectPath)).guard();
    return await agentService.setEntryInContext(sessionId, entryId, inContext === true, projectPath);
  });
  ipcMain.handle("agent:imageRetryCandidates", async (_e, { sessionId, failedEntryId, projectPath }: { sessionId: string; failedEntryId: string; projectPath?: string }) => {
    (await desktopSession(_e, sessionId, projectPath)).guard();
    return await agentService.getImageRetryCandidates(sessionId, failedEntryId, projectPath);
  });
  ipcMain.handle("agent:contextImageStats", async (_e, { sessionId, projectPath }: { sessionId: string; projectPath?: string }) => {
    (await desktopSession(_e, sessionId, projectPath)).guard();
    return await agentService.getContextImageStats(sessionId, projectPath);
  });
  ipcMain.handle("agent:removeContextImages", async (_e, { sessionId, selectedEntryIds, projectPath }: { sessionId: string; selectedEntryIds: string[]; projectPath?: string }) => {
    (await desktopSession(_e, sessionId, projectPath)).guard();
    return await agentService.removeContextImages(sessionId, selectedEntryIds, projectPath);
  });
  ipcMain.handle("agent:prepareImageRetry", async (_e, { sessionId, failedEntryId, selectedEntryIds, omitCurrentImages, projectPath }: { sessionId: string; failedEntryId: string; selectedEntryIds: string[]; omitCurrentImages: boolean; projectPath?: string }) => {
    (await desktopSession(_e, sessionId, projectPath)).guard();
    return await agentService.prepareImageRetry(sessionId, failedEntryId, selectedEntryIds, omitCurrentImages === true, projectPath);
  });
  ipcMain.handle("agent:chatStatus", (_e, { sessionId }) => {
    return sessionCall(_e, sessionId, () => agentService.getChatStatus(sessionId));
  });
  // 忙碌态兜底查询：渲染层 busy 由事件驱动，事件丢失时会卡在忙碌态——定时问主进程要真相源
  //（busy=本进程登记的占用态，唯一判据；sdkIdle 只用于日志排查，见 AgentService.getBusyState）
  ipcMain.handle("agent:busyState", (_e, { sessionId }) => {
    return sessionCall(_e, sessionId, () => agentService.getBusyState(sessionId));
  });
  ipcMain.handle("agent:getBufferedStream", (_e, { sessionId }) => {
    return sessionCall(_e, sessionId, () => agentService.getBufferedStream(sessionId));
  });
  ipcMain.handle("agent:getThinkingLevels", (_e, { sessionId }) => sessionCall(_e, sessionId, () => agentService.getThinkingInfo(sessionId)));
  ipcMain.handle("sandbox:session-status", (_e, { sessionId }) => sessionCall(_e, sessionId, () => agentService.getSandboxPrewarm(sessionId)));
  ipcMain.handle("agent:getModelThinkingSupport", async (_e, { modelId, provider, intrinsic }) => await agentService.getModelThinkingSupport(modelId, provider, intrinsic === true));
  // 按模型 id 查定义（窗口/输出等静态值，无需会话）：同名模型按会话供应商区分。
  // 用于聊天页打开即显示上下文窗口——窗口是模型属性，不该等会话/广播
  ipcMain.handle("agent:getModelInfo", async (_e, input: { modelId?: string; provider?: string }) => {
    const modelId = input?.modelId;
    if (!modelId) return null;
    const { getModelRuntime } = await import("./services/pi-init");
    const rt = await getModelRuntime(store);
    const p = store.getSettings().apiProviders;
    const activeId = input.provider ?? p?.current;
    const cfg = activeId ? p?.configs?.[activeId] : undefined;
    const pid = cfg ? (cfg.presetId === "custom" ? (activeId ?? cfg.presetId) : cfg.presetId) : undefined;
    const model = pid ? rt.getModel(pid, modelId) : undefined;
    if (!model) return null;
    return { name: model.name, contextWindow: model.contextWindow, maxTokens: model.maxTokens };
  });
  ipcMain.handle("agent:setModel", (_e, { sessionId, model, provider }) => {
    return sessionCall(_e, sessionId, check => agentService.setModel(sessionId, model, provider, check));
  });
  function registerUploads(event: Electron.IpcMainInvokeEvent, sessionId: string, text: unknown, projectPath?: string) {
    try {
      if (typeof text !== "string" || !/\[(?:Image|File) #/.test(text)) return;
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner || owner.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
      const id = getWindowProjectId(owner.id);
      if (!id || (projectPath && !chatWorkspaceRoot(event, projectPath))) return;
      bindDesktopUploads(id, sessionId, event.sender.id, text);
    } catch { /* 附件回读不可用不能影响消息本身的发送和回执。 */ }
  }

  ipcMain.handle("agent:sendMessage", async (event, { projectPath, message, sessionId, permissionMode, model, provider, images, thinkingLevel, systemPayload, tabId, memoryMode, workspaceKey, workspaceProjectId }) => {
    const ready = creationSessionReady(projectService, projectPath, sessionId, systemPayload);
    const sessionCheck = sessionId != null ? (await desktopSession(event, sessionId, projectPath)).guard
      : desktopScope(event, projectPath, !!ready).check;
    if (ready) {
      const project = projectService.get(systemPayload.details.creationProjectId);
      if (!project?.exists || sessionProjectPath(project.path) !== sessionProjectPath(projectPath)
        || project.creationRules?.revision !== systemPayload.details.creationRevision) throw Error("新建项目配置已变化");
    }
    sessionCheck();
    record("ipc.send", traceFor(sessionId)?.trace, event.sender.id);
    if(workspaceKey!==undefined && (sessionId || typeof workspaceKey!=="string" || !/^[a-f0-9]{64}$/.test(workspaceKey) || p.relative(historyRoot(event, workspaceProjectId),p.resolve(resolveHome(projectPath)))!==""))throw Error("Invalid first-send workspace");
    bindPiExtensionWindow(projectPath, event.sender.id);
    try {
      const draftKey = typeof tabId === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(tabId) ? windowsDraftKey(event.sender.id, tabId) : undefined;
      const window = BrowserWindow.fromWebContents(event.sender) ?? undefined;
      const result = await agentService.sendMessage(projectPath, message, sessionId ?? null, permissionMode, window, provider && model ? { provider, model } : model, images, thinkingLevel, systemPayload, tabId, memoryMode === undefined ? undefined : z.enum(["record", "use", "off"]).parse(memoryMode),ready, draftKey, data => { if (!event.sender.isDestroyed()) event.sender.send("agent:sandbox-preparation", data); }, undefined, false, workspaceKey, sessionCheck);
      if (!isHiddenMessage(systemPayload)) registerUploads(event, result.sessionId, message, projectPath);
      if (!isHiddenMessage(systemPayload)) broadcast("agent:stream", {
        type: "user_message",
        sessionId: result.sessionId,
        chatId: result.chatId,
        text: message,
        timestamp: Date.now(),
        details: { sourceTabId: tabId, messageId: randomUUID() },
      });
      return result;
    } catch (e) {
      record("ipc.failed", traceFor(sessionId)?.trace, event.sender.id, e instanceof Error ? e.stack : undefined);
      console.error("[ipc] sendMessage 失败:", (e as Error).message);
      throw e;
    }
  });
  // 子任务的归属沿用委派注册表，只允许所属主会话控制。
  function backgroundOwner(id?: string) {
    if (!id) throw Error("后台任务不可用");
    const parent = getRunningSummary().tasks.find(row => row.sessionId && getOwnedSessionIds(row.sessionId).has(id));
    return resolveParentSessionId(parent?.sessionId ?? id);
  }
  ipcMain.handle("agent:stop-delegation", (event, { delegationId, taskIndex }) => {
    const task = getRunningSummary().tasks.find(row => row.delegationId === delegationId && row.index === taskIndex);
    if (!task) throw Error("后台任务不可用");
    return sessionCall(event, backgroundOwner(task.sessionId), () => agentService.stopDelegationTask(delegationId, taskIndex));
  });
  ipcMain.handle("agent:delegations", (_e, { sessionId }: { sessionId: string }) =>
    sessionCall(_e, sessionId, () => agentService.getRunningDelegationsSnapshot(sessionId)),
  );
  ipcMain.handle("agent:stop-shell", (event, { shellId }) => {
    const task = backgroundShellRegistry.list().find(row => row.id === shellId);
    if (!task) throw Error("后台任务不可用");
    return sessionCall(event, backgroundOwner(task.sessionId), () => {
      if (!backgroundShellRegistry.list().includes(task)) throw Error("后台任务不可用");
      backgroundShellRegistry.stop(task.id, "user");
    });
  });
  ipcMain.handle("agent:running-state", async event => {
    const { scope, check } = desktopScope(event);
    await ensureSessionManagerClass();
    check();
    const running = agentService.getRunningSessionIds();
    const tasks = getRunningSummary().tasks.filter(task => task.sessionId);
    const shells = backgroundShellRegistry.list().filter(shell => shell.sessionId);
    const ids = new Set([...running, ...tasks.map(t => backgroundOwner(t.sessionId)), ...shells.map(s => backgroundOwner(s.sessionId))]);
    const allowed = new Set(ownedSessionRows(scope, [...ids].map(sessionId => ({ sessionId })),
      id => agentService.findActiveChat(id)).map(row => row.sessionId));
    const visible = tasks.filter(task => allowed.has(backgroundOwner(task.sessionId)));
    return {
      runningSessionIds: running.filter(id => allowed.has(id)),
      delegations: { count: new Set(visible.map(t => t.delegationId)).size, tasks: visible },
      shells: shells.filter(s => allowed.has(backgroundOwner(s.sessionId))).map(({ id, command, startedAt, status, logPath, sessionId }) =>
        ({ id, command, startedAt, status, logPath, sessionId })),
    };
  });
  ipcMain.handle("agent:steer", async (_e, { sessionId, text, images, tabId }) => {
    const { guard } = await desktopSession(_e, sessionId);
    guard();
    void agentService.steer(sessionId, text, images, guard).then(() => {
      registerUploads(_e, sessionId, text);
      broadcast("agent:stream", {
        type: "user_message",
        sessionId,
        text,
        timestamp: Date.now(),
        details: { sourceTabId: tabId, messageId: randomUUID() },
      });
    }).catch((err: unknown) => {
      const raw = err instanceof Error ? err.message : String(err);
      console.error(`[ipc] agent:steer 失败 sessionId=${sessionId}:`, raw);
      // 插话投递失败 → 广播 error 让对应会话清 busy 并提示重试,避免前端无响应悬挂
      broadcast("agent:stream", { type: "error", sessionId, message: "插话发送失败，请重试", canRetry: true });
    });
  });
  ipcMain.handle("agent:followUp", async (_e, { sessionId, text }) => {
    (await desktopSession(_e, sessionId)).guard();
    void agentService.followUp(sessionId, text).catch((err: unknown) => {
      const raw = err instanceof Error ? err.message : String(err);
      console.error(`[ipc] agent:followUp 失败 sessionId=${sessionId}:`, raw);
      broadcast("agent:stream", { type: "error", sessionId, message: "消息发送失败，请重试", canRetry: true });
    });
  });
  const chatQueueSessionId = z.string().refine(isSafeSessionId);
  const chatQueueDraft = z.object({
    text: z.string(),
    prompt: z.string().min(1),
    attaches: z.array(z.object({
      name: z.string(), path: z.string(), dataUrl: z.string().optional(), kind: z.enum(["image", "doc"]),
    })),
    images: z.array(z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() })).optional(),
  }).refine(draft => draft.text.trim() || draft.attaches.length > 0);
  ipcMain.handle("agent:queue-message", async (_e, payload: unknown) => {
    const { sessionId, draft, id } = z.object({ sessionId: chatQueueSessionId, draft: chatQueueDraft, id: z.uuid().optional() }).parse(payload);
    const { guard } = await desktopSession(_e, sessionId);
    const accepted = agentService.enqueueChatMessage(sessionId, draft, id, guard);
    if (accepted) registerUploads(_e, sessionId, draft.prompt);
    return accepted;
  });
  ipcMain.handle("agent:read-chat-queue", (_e, input: unknown) => {
    const id = chatQueueSessionId.parse(input);
    return sessionCall(_e, id, () => agentService.getChatQueue(id));
  });
  ipcMain.handle("agent:chat-queue-action", (_e, payload: unknown) => {
    const { sessionId, id, action } = z.object({
      sessionId: chatQueueSessionId, id: z.uuid(), action: z.enum(["guide", "edit", "delete"]),
    }).parse(payload);
    return sessionCall(_e, sessionId, () => agentService.actOnQueuedMessage(sessionId, id, action));
  });
  ipcMain.handle("agent:compact", async (_e, { sessionId }) => {
    await sessionCall(_e, sessionId, () => agentService.compact(sessionId));
  });
  // 按需激活会话（重启后未发过消息的会话不在主进程活跃列表，打开会话时需先恢复）
  ipcMain.handle("agent:activate", async (event, { sessionId, projectPath }) => {
    return sessionCall(event, sessionId, (guard, root) => {
      bindPiExtensionWindow(root, event.sender.id);
      return agentService.activateSession(sessionId, root, guard);
    }, projectPath);
  });
  ipcMain.handle("agent:setThinkingLevel", (_e, { sessionId, level }) => {
    return sessionCall(_e, sessionId, () => agentService.setThinkingLevel(sessionId, level));
  });
  ipcMain.handle("agent:cycleModel", async (_e, { sessionId, direction }) => {
    await sessionCall(_e, sessionId, () => agentService.cycleModel(sessionId, direction));
  });
  ipcMain.handle("agent:setActiveTools", (_e, { sessionId, toolNames }) => {
    return sessionCall(_e, sessionId, () => agentService.setActiveTools(sessionId, toolNames));
  });
  ipcMain.handle("agent:ask-response", (_e, { requestId, answers }) => {
    // ask_user 的回答：answers 为 null/空 = 用户取消（ask-closed 由 respondAsk 广播）
    const ask = getPendingAskSnapshots().find(row => row.requestId === requestId);
    if (!ask) return null;
    return sessionCall(_e, ask.sessionId, () => respondAsk(requestId, answers));
  });
  ipcMain.handle("agent:getPiProviders", async () => {
    const { getPiProviders } = await import("./services/pi-init");
    return await getPiProviders(store);
  });
  ipcMain.handle("agent:getPiModels", async (_e, { providerName }) => {
    const { getPiModels } = await import("./services/pi-init");
    return getPiModels(providerName, store);
  });
  ipcMain.handle("agent:getPiProviderInfo", async (_e, { providerName }) => {
    const { getPiProviderInfo } = await import("./services/pi-init");
    return getPiProviderInfo(providerName, store);
  });
  ipcMain.handle("agent:sessionStats", async (_e, { sessionId, projectPath }) => {
    return sessionCall(_e, sessionId, async (check, root) => {
      const stats = await agentService.getSessionStats(sessionId, root);
      check();
      return stats;
    }, projectPath);
  });
  ipcMain.handle("agent:killChat", async (event, { chatId }) => {
    const chat = agentService.desktopRunOwner(chatId, true);
    if (!chat || !("sessionId" in chat)) return;
    (await desktopSession(event, chat.sessionId, chat.projectPath)).guard();
    if (agentService.desktopRunOwner(chatId, true) !== chat) throw Error("任务已变更");
    return agentService.killChat(chatId);
  });
  // 关闭 tab 回收:保留 2 分钟后 kill(重开时 cancel)
  ipcMain.handle("agent:reclaim-chat", (_e, { sessionId }) => {
    return sessionCall(_e, sessionId, () => agentService.reclaimChat(sessionId));
  });
  ipcMain.handle("agent:cancel-reclaim", (_e, { sessionId }) => {
    return sessionCall(_e, sessionId, () => agentService.cancelReclaim(sessionId));
  });
  ipcMain.handle("agent:kill-session", (_e, { sessionId }) => {
    return sessionCall(_e, sessionId, () => agentService.killSession(sessionId));
  });

  // skill:*
  ipcMain.handle("pi-extension:list", guard(z.object({ projectPath: pathString.optional() }).loose(), ({ projectPath }) => discoverAvailableExtensions({ projectPath })));
  ipcMain.handle("pi-extension:approve", async (event, input: unknown) => {
    const { id, fingerprint, enabled, projectPath } = expectPayload(
      z.object({ id: nonEmptyString, fingerprint: nonEmptyString, enabled: z.boolean(), projectPath: pathString.optional() }).loose(), input,
    );
    const items = await discoverAvailableExtensions({ projectPath });
    const item = items.find((candidate) => candidate.id === id && candidate.fingerprint === fingerprint);
    if (!item || !item.enabledInPi || !item.fingerprint) throw new Error("扩展已变更，请刷新列表后重试");
    if (enabled) {
      if (event.sender.isDestroyed()) return items;
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner) return items;
      const answer = await dialog.showMessageBox(owner, {
        type: "warning",
        title: t("dialogs.enableExtension"),
        message: t("dialogs.enableExtensionMessage", { name: item.name }),
        detail: t("dialogs.enableExtensionDetail", { path: item.path }),
        buttons: [t("common.cancel"), t("dialogs.enableExtensionButton")], defaultId: 0, cancelId: 0,
      });
      if (answer.response !== 1) return items;
    }
    await setPiExtensionApproved(id, fingerprint, enabled, { projectPath });
    return discoverAvailableExtensions({ projectPath });
  });
  ipcMain.handle("pi-extension:prompt-answer", (event, input: unknown) => {
    const { id, value } = expectPayload(z.object({ id: z.string().uuid(), value: z.union([z.string(), z.boolean()]).optional() }).loose(), input);
    answerPiExtensionPrompt(event.sender.id, id, value);
  });
  ipcMain.handle("pi-extension:reveal", guard(z.object({ id: nonEmptyString, projectPath: pathString.optional() }).loose(), async ({ id, projectPath }) => {
    const item = (await discoverAvailableExtensions({ projectPath })).find((candidate) => candidate.id === id);
    if (!item || !fs.existsSync(item.path)) throw new Error("扩展文件不存在");
    shell.showItemInFolder(item.path);
  }));
  ipcMain.handle("skill:list", (_e, { projectPath }: { projectPath?: string }) => scanSkills(projectPath));
  ipcMain.handle("skill:get", (_e, { skillPath }: { skillPath: string }) => readSkill(skillPath));
  ipcMain.handle("skill:toggle", (_e, { name, enabled }: { name: string; enabled: boolean }) => { toggleSkill(name, enabled); });
  ipcMain.handle("skill:createManaged", (_e, { name, description, body, projectPath }: { name: string; description: string; body: string; projectPath?: string }) =>
    writeManagedSkill({ action: "create", name, description, body }, projectPath));
  ipcMain.handle("skill:updateManaged", (_e, { name, description, body }: { name: string; description?: string; body?: string }) =>
    writeManagedSkill({ action: "update", name, description, body }));
  ipcMain.handle("skill:deleteManaged", (_e, { name }: { name: string }) =>
    writeManagedSkill({ action: "delete", name }));
  ipcMain.handle("skill:delete", (_e, { skillPath, projectPath }: { skillPath: string; projectPath?: string }) =>
    deleteSkill(skillPath, projectPath));
  ipcMain.handle("skill:getStats", () => getSkillStats());
  ipcMain.handle("skill:import", (_e, { source, name, overwrite }: { source: string; name?: string; overwrite?: boolean }) =>
    /^https:\/\//i.test(source.trim())
      ? importSkillFromUrl(source, { name, overwrite })
      : importSkillFromDir(source, { name, overwrite }));

  // mcp:*
  ipcMain.handle("mcp:list", (_e, { projectPath } = {} as { projectPath?: string }) => scanMcpServers(projectPath));
  ipcMain.handle("mcp:toggle", (_e, { name, enabled }: { name: string; enabled: boolean }) => {
    toggleMcpServer(name, enabled);
    reloadMcpTools(); // 关闭旧连接，按当前配置快照重建 Pi MCP
  });
  ipcMain.handle("mcp:requiredKeys", () => getMcpRequiredKeys());
  // 配置写入完成后由 Pi 控制接口重建连接；状态查询自身不发起连接。
  ipcMain.handle("mcp:save", (_e, { name, cfg, scope, projectPath }: { name: string; cfg: McpServerConfig; scope?: McpScope; projectPath?: string }) => {
    const r = saveMcpServer(name, cfg, { scope, projectPath });
    if (r.ok) {
      reloadMcpTools();
    }
    return r;
  });
  ipcMain.handle("mcp:delete", (_e, { name, scope, projectPath }: { name: string; scope?: McpScope; projectPath?: string }) => {
    const r = deleteMcpServer(name, { scope, projectPath });
    if (r.ok) {
      reloadMcpTools();
    }
    return r;
  });
  ipcMain.handle("mcp:get", (_e, { name, scope, projectPath }: { name: string; scope?: McpScope; projectPath?: string }) => getMcpServerConfig(name, { scope, projectPath }));
  ipcMain.handle("mcp:configPath", () => getMcpConfigPath());
  ipcMain.handle("mcp:status", (_e, { projectPath }: { projectPath?: string }) => {
    return getMcpStatus(projectPath);
  });
  ipcMain.handle("mcp:test", (_e, { cfg, projectPath }: { cfg: McpServerConfig; projectPath?: string }) => testMcpServer(cfg, projectPath));
  ipcMain.handle("mcp:login", (event, { name, projectPath }: { name: string; projectPath?: string }) => {
    if (projectPath) bindPiExtensionWindow(projectPath, event.sender.id);
    return loginMcpServer(name, projectPath);
  });
  ipcMain.handle("mcp:logout", (_e, { name, projectPath }: { name: string; projectPath?: string }) => logoutMcpServer(name, projectPath));
  ipcMain.handle("mcp:retry", (_e, { name, projectPath }: { name: string; projectPath?: string }) => retryMcpServer(name, projectPath));
  ipcMain.handle("mcp:importText", (_e, { text }: { text: string }) => {
    const parsed = parseMcpConfig(text);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const results: string[] = [];
    for (const [name, cfg] of Object.entries(parsed.parsed.servers)) {
      const r = saveMcpServer(name, cfg);
      results.push(r.ok ? `✅ ${name}（${cfg.type}）已添加` : `❌ ${name}：${r.error}`);
    }
    reloadMcpTools();
    return { ok: results.some((r) => r.startsWith("✅")), message: results.join("\n"), notes: parsed.parsed.notes };
  });
  ipcMain.handle("mcp:approve", (_e, { name, projectPath }: { name: string; projectPath: string }) => {
    approveMcpServer(projectPath, name);
    reloadMcpTools();
  });

  // upload:*
  ipcMain.handle("upload:stats", guard(z.object({ sortBy: z.enum(["time", "size"]).optional() }).loose(), (data) => getUploadStats(data.sortBy)));
  // cleanFiles 内部还有 basename/目录包含双重校验（1.2）——这里先拦非数组/非字符串载荷
  ipcMain.handle("upload:clean", guard(z.object({ filenames: z.array(z.string().min(1)) }).loose(), (data) => cleanFiles(data.filenames)));
  ipcMain.handle("upload:cleanAll", () => cleanAll());
  ipcMain.handle("upload:openDir", () => {
    const dir = p.join(emHome(), "uploads");
    shell.openPath(dir);
  });

  // conversation:* — backed by SDK session APIs
  // issue:* - 本地问题记录
  ipcMain.handle("issue:list", (_e, { projectPath }) => listIssues(projectPath));
  ipcMain.handle("issue:add", (_e, { projectPath, title, module }) => addIssue(projectPath, title, module));
  ipcMain.handle("issue:set-status", (_e, { projectPath, id, status }) => setStatus(projectPath, id, status as IssueStatus));
  ipcMain.handle("issue:update", (_e, { projectPath, id, patch }) => updateIssue(projectPath, id, patch));
  ipcMain.handle("issue:delete", (_e, { projectPath, id }) => deleteIssue(projectPath, id));

  // process:* - 项目运行进程管理（按 commandId）
  ipcMain.handle("process:detect", (_e, { projectPath }) => {
    if (!projectService.isTrashingDirectory(projectPath)) ensureRunJsonWatch(projectPath);
    return detectRunnable(projectPath);
  });
  ipcMain.handle("process:save-run-json", (_e, { projectPath, runnables }) => {
    assertProjectAvailable(projectPath);
    saveRunJson(projectPath, runnables);
  });
  ipcMain.handle("process:ask-repair", (_e, { projectPath, summary }) => agentService.steerProjectRepair(projectPath, summary));
  ipcMain.handle("process:start", async (_e, { projectPath, commandId, port }) => {
    await waitForUserEnv();
    assertProjectAvailable(projectPath);
    return startProcess(projectPath, commandId, port, assertProjectAvailable);
  });
  ipcMain.handle("process:stop", (_e, { commandId, projectPath }) => stopProcess(commandId, projectPath));
  ipcMain.handle("process:restart", async (_e, { projectPath, commandId }) => {
    await waitForUserEnv();
    assertProjectAvailable(projectPath);
    return restartProcess(projectPath, commandId, assertProjectAvailable);
  });
  ipcMain.handle("process:status", (_e, { commandId, projectPath }) => getStatus(commandId, projectPath));
  ipcMain.handle("process:running-ids", (_e, args?: { projectPath?: string }) => getRunningIds(args?.projectPath));
  ipcMain.handle("process:checkPort", (_e, { port }) => checkPort(port));
  ipcMain.handle("process:killPort", (_e, { port }) => killPort(port));
  ipcMain.handle("conv:list", (_e, { projectPath, includePreview }) =>
    sessionList(_e, projectPath, includePreview));
  ipcMain.handle("conv:listDesign", (_e, { projectPath }) => sessionList(_e, projectPath, true, true));
  ipcMain.handle("conv:get", (_e, { id, projectPath }) => sessionCall(_e, id, async (check, root) => {
    const info = await getSessionInfo(id, root);
    check();
    return info;
  }, projectPath));
  ipcMain.handle("conv:design-sessions", () => getDesignSessionIds());
  ipcMain.handle("conv:messages", async (_e, { id, projectPath }) => {
    const trace = traceFor(id)?.trace;
    const started = performance.now();
    try {
      const access = await desktopSession(_e, id, projectPath);
      access.guard();
      const messages = await getSessionMessages(id, access.projectPath);
      access.guard();
      record("history.load", trace, Math.round(performance.now() - started));
      return messages;
    } catch (error) {
      record("history.failed", trace, undefined, error instanceof Error ? error.stack : undefined);
      throw error;
    }
  });
  const changeQuery = z.object({ project: pathString, sessionId: nonEmptyString.max(256) });
  const changeSession = async (event: Electron.IpcMainInvokeEvent, projectPath: string, sessionId: string) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const currentRoot = () => {
      if (!window || window.isDestroyed() || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
      const id = getWindowProjectId(window.id);
      const project = id ? projectService.get(id) : undefined;
      if (project?.exists) return p.resolve(resolveHome(project.path));
    };
    const root = currentRoot();
    if (!root || root !== p.resolve(resolveHome(projectPath)) || !isSafeSessionId(sessionId)) return;
    const access = await desktopSession(event, sessionId, root);
    access.guard();
    const chat = agentService.findActiveChat(sessionId);
    const manager = chat?.session && chat.sessionId === sessionId && chat.projectPath === root
      ? chat.session.sessionManager
      : await openProjectSessionManager(sessionId, root);
    access.guard();
    if (currentRoot() === root) return manager;
  };
  ipcMain.handle("project-deliveries:list", async (event, payload: unknown): Promise<ProjectDeliveryPage> => {
    const { project, offset } = expectPayload(z.object({ project: pathString, offset: z.number().int().nonnegative() }), payload);
    const root = p.resolve(resolveHome(project));
    const window = BrowserWindow.fromWebContents(event.sender);
    const projectId = window && getWindowProjectId(window.id);
    const registered = projectId ? projectService.get(projectId) : undefined;
    if (event.senderFrame !== event.sender.mainFrame || !registered?.exists || p.resolve(resolveHome(registered.path)) !== root) {
      return { items: [], nextOffset: null };
    }
    const sessions = await listSessions(root);
    const items: ProjectDelivery[] = [];
    const page = sessions.slice(offset, offset + 12);
    for (const session of page) {
      const manager = await changeSession(event, root, session.sessionId);
      if (!manager) continue;
      const executionRoot = await resolveSessionWorkspacePath(root, session.sessionId).catch(() => null);
      const origin = { sessionId: session.sessionId, sessionTitle: session.title };
      const seenFiles = new Set<string>();
      for (const change of listTurnFileChanges(manager).sort((a, b) => b.expiresAt - a.expiresAt)) {
        for (const file of change.files) {
          if (seenFiles.has(file.path) || seenFiles.size >= 30) continue;
          seenFiles.add(file.path);
          if (!executionRoot) continue;
          const absolute = p.resolve(executionRoot, file.path);
          try {
            if (file.kind === "deleted" || !fileService.isPathSafe(absolute, executionRoot) || !fs.statSync(absolute, { throwIfNoEntry: false })?.isFile()) continue;
          } catch { continue; }
          items.push({ ...origin, kind: "file", path: absolute, name: file.path });
        }
      }
      let replies = 0;
      for (const entry of [...manager.getBranch()].reverse()) {
        if (replies >= 12) break;
        if (entry.type !== "message" || entry.message.role !== "assistant") continue;
        for (const block of entry.message.content) {
          if (block.type !== "text" || replies >= 12) continue;
          for (const match of block.text.matchAll(/^ {0,3}```(html|mermaid)[ \t]*\r?\n([\s\S]*?)^ {0,3}```[ \t]*$/gim)) {
            const kind = match[1]?.toLowerCase() === "mermaid" ? "mermaid" : "html";
            const source = match[2]!.trim();
            if (!source || source.length > (kind === "mermaid" ? 32000 : 512 * 1024)) continue;
            items.push({ ...origin, kind, source, name: kind === "mermaid" ? "Mermaid" : "HTML" });
            if (++replies >= 12) break;
          }
        }
      }
    }
    return { items, nextOffset: offset + page.length < sessions.length ? offset + page.length : null };
  });
  ipcMain.handle("project:has-git", async(event, id: unknown) => {
    record("git.status");
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || typeof id !== "string" || event.senderFrame !== event.sender.mainFrame || getWindowProjectId(window.id) !== id) return false;
    const project = projectService.get(id);
    if(!project?.exists || !fs.existsSync(p.join(resolveHome(project.path),".git")))return false;
    try{await gitReadOnly(p.resolve(resolveHome(project.path)),bundledWindowsToolchain()?.git||"git");return !window.isDestroyed()&&getWindowProjectId(window.id)===id}catch{return false}
  });
  ipcMain.handle("project:desk", async (event, request: DeskAction) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const id = win && getWindowProjectId(win.id);
    const project = id && projectService.get(id);
    if (!win || !project || !project.exists || event.senderFrame !== event.sender.mainFrame) throw Error("Open a project first");
    const service = desk(project.path);
    const check = () => {
      if (win.isDestroyed() || getWindowProjectId(win.id) !== id || projectService.get(project.id)?.path !== project.path)
        throw Error("Project changed");
    };
    switch (request.action) {
      case "load": return service.load();
      case "save": return service.budget(request.budget);
      case "preview": return service.preview(request.id);
      case "add": {
        const pick = await dialog.showOpenDialog(win, { defaultPath: resolveHome(project.path), properties: ["openFile"] });
        check();
        if (pick.canceled) return service.load();
        const state = await service.add(pick.filePaths[0]);
        check();
        return state;
      }
      case "remove":
      case "export": {
        const source = service.snapshot(request.id);
        const item = service.load().files.find(f => f.id === request.id)!;
        if (request.action === "remove") {
          const answer = await dialog.showMessageBox(win, { message: item.name + " v" + item.version,
            buttons: [t("common.cancel"), t("common.delete")], cancelId: 0, defaultId: 0 });
          check();
          return answer.response === 1 ? service.remove(request.id) : service.load();
        }
        const pick = await dialog.showSaveDialog(win, { defaultPath: item.name });
        check();
        if (!pick.canceled && pick.filePath) await (await import("node:fs/promises")).copyFile(source, pick.filePath);
        check();
        return service.load();
      }
      default: throw Error("Unknown action");
    }
  });
  function historyRoot(event: Electron.IpcMainInvokeEvent, id: unknown) {
    const win = BrowserWindow.fromWebContents(event.sender);
    const project = typeof id === "string" && projectService.get(id);
    if (!win || !project || !project.exists || event.senderFrame !== event.sender.mainFrame || getWindowProjectId(win.id) !== id)
      throw Error("Invalid project");
    return p.resolve(resolveHome(project.path));
  }
  registerHistoryIpc(ipcMain,historyRoot,ensureGitBinary, dir=>projectService.import_(dir,{seedRules:false}).id);
  const gitBinary = () => bundledWindowsToolchain()?.git || undefined;
  const gitMatches = (directory: string) => (candidate: string) => pathHitsAny(candidate, [directory], directory)
    || pathHitsAny(directory, [candidate], candidate);
  const gitBusy = (directory: string) => {
    const matches = gitMatches(directory);
    return projectService.isTrashingDirectory(directory) || agentService.hasRunningProjectWork(matches)
      || squad.hasRunningProjectWork(matches) || hasRunningProjectProcess(matches)
      || [...shellJobs.values()].some(job => matches(job.root));
  };
  const reserveGit = (directory: string) => {
    const release = reserveGitWorkspace(directory);
    const releaseAgent = agentService.reserveProjectRemoval(gitMatches(directory));
    return () => { releaseAgent(); release(); };
  };
  const gitWorkspace = async (event: Electron.IpcMainInvokeEvent, id: unknown, session?: unknown, passive = false) => {
    const root = historyRoot(event, id);
    if (session !== undefined && (typeof session !== "string" || !isSafeSessionId(session))) throw Error("Invalid session");
    if (typeof session === "string") {
      const live = agentService.findActiveChat(session);
      if (!(live?.sessionId === session && !p.relative(root, live.projectPath)) && !await findPiSessionFile(root, session)) throw Error("Invalid session");
    }
    const directory = await resolveSessionWorkspacePath(root, typeof session === "string" ? session : undefined, passive ? gitBinary() : await ensureGitBinary());
    if (historyRoot(event, id) !== root) throw Error("Project changed");
    return directory;
  };
  registerGitPushIpc(ipcMain, gitWorkspace, gitBinary, directory => projectService.isTrashingDirectory(directory));
  registerGitCommitIpc(ipcMain, gitWorkspace, gitBinary, directory => {
    if (projectService.isTrashingDirectory(directory)) throw Error("GIT_BUSY");
  }, directory => reserveGitWorkspace(directory, "git-only"), {
    getBackend: async sessionId => {
      if (sessionId) return agentService.getSessionBackend(sessionId);
      const repository = await getNativeConfig(store);
      const runtime = await repository.getRuntime();
      const revision = repository.modelConfigRevision(false);
      return { runtime, model: repository.getDefaultModel(), isCurrent: () => repository.modelConfigRevision(false) === revision };
    },
    language: () => getUiLanguageState(store).locale,
  });
  const merge = registerMergeIpc(ipcMain, historyRoot, gitBinary, p.join(emHome(), "git-merge-drafts"), gitBusy, reserveGit, ensureGitBinary);
  registerGitMergeAiIpc(ipcMain, historyRoot, store, (root, _owner, id, path) => merge.conflict(root, id, path));
  ipcMain.handle("project:workspace-location",(event,id:unknown,sid?:string)=>locateWorkspace(historyRoot(event,id),sid,gitBinary()));
  const preparedWorkspaces=new Map<string,{signature:string;result:ReturnType<typeof prepareWorkspace>}>();
  ipcMain.handle("project:workspace-prepare",async(event,id:unknown,input:unknown,nonce?:string)=>{
    const request=z.discriminatedUnion("kind",[z.object({kind:z.literal("local")}),z.object({kind:z.literal("existing"),key:z.string().regex(/^[a-f0-9]{64}$/)}),z.object({kind:z.literal("new"),base:z.string().min(1).max(512)})]).parse(input);
    const root=historyRoot(event,id),git=request.kind==="local"?gitBinary():await ensureGitBinary();
    const prepare=()=>{if(historyRoot(event,id)!==root)throw Error("Project changed");return prepareWorkspace(root,request,git)};
    if(request.kind!=="new")return prepare();
    const token=z.uuid().parse(nonce),signature=JSON.stringify([root,request]),requestKey=event.sender.id+":"+token;
    const cached=preparedWorkspaces.get(requestKey);if(cached){if(cached.signature!==signature)throw Error("Workspace request changed");return cached.result}
    const result=withGitMutationLock(root,prepare,git);preparedWorkspaces.set(requestKey,{signature,result});
    try{const value=await result;if(preparedWorkspaces.size>256)preparedWorkspaces.delete(preparedWorkspaces.keys().next().value!);return value}
    catch(error){preparedWorkspaces.delete(requestKey);throw error}
  });
  ipcMain.handle("project:workspace-managed",(event,id:unknown,key:string)=>inspectManagedWorkspace(historyRoot(event,id),key,gitBinary()));
  ipcMain.handle("project:branch-remove",async(event,id:unknown,branch:string)=>{
    const root=historyRoot(event,id),git=await ensureGitBinary(),win=BrowserWindow.fromWebContents(event.sender)!;
    const preview=await previewBranchRemoval(root,branch,git);
    const confirm=await dialog.showMessageBox(win,{type:"warning",message:t("workspace.branchDeleteConfirm"),detail:branch+" → "+preview.current+" · "+preview.id.slice(0,10),buttons:[t("common.cancel"),t("workspace.branchDelete")],defaultId:0,cancelId:0});
    if(confirm.response!==1)return false;
    const release=reserveGit(root);
    try{return await withGitMutationLock(root,async()=>{
      if(historyRoot(event,id)!==root)throw Error("Project changed");
      if(gitBusy(root))throw Error(t("messages.projectTrashBusy"));
      await deleteMergedBranch(root,preview,git);return true;
    },git)}finally{release()}
  });
  ipcMain.handle("project:workspace-remove",async(event,id:unknown,key:string)=>{
    const root=historyRoot(event,id),git=await ensureGitBinary(),win=BrowserWindow.fromWebContents(event.sender)!;
    const target=await registeredWorkspacePath(root,key,git);
    const count=await workspaceLinkCount(root,key);
    const choice=await dialog.showMessageBox(win,{type:"warning",message:t("workspace.cleanupConfirm"),detail:target+"\n"+t("workspace.linkedCount",{count:String(count)}),buttons:[t("common.cancel"),t("workspace.cleanup")],defaultId:0,cancelId:0});
    if(choice.response!==1)return false;
    if(historyRoot(event,id)!==root)throw Error("Project changed");
    const matches=(dir:string)=>[root,target].some(base=>{const rel=p.relative(base,p.resolve(dir));return !rel||(!rel.startsWith(".."+p.sep)&&rel!==".."&&!p.isAbsolute(rel))});
    const releaseGit=reserveGitWorkspace(target);
    const release=agentService.reserveProjectRemoval(matches);
    try {
      return await withGitMutationLock(root,async()=>{
        if(agentService.hasRunningProjectWork(matches)||squad.hasRunningProjectWork(matches)||hasRunningProjectProcess(matches)||[...shellJobs.values()].some(job=>matches(job.root))) throw Error(t("messages.projectTrashBusy"));
        await agentService.releaseIdleProjectChats(matches);
        if(historyRoot(event,id)!==root)throw Error("Project changed");
        if(await workspaceLinkCount(root,key)!==count)throw Error("Workspace conversations changed");
        await removeManagedWorkspace(root,key,git);return true;
      },git);
    } finally { release(); releaseGit(); }
  });
  ipcMain.handle("project:interrupted", async (event, input: unknown) => {
    const { project, sessionId } = expectPayload(changeQuery, input);
    if (!await changeSession(event, project, sessionId)) return [];
    return interruptedTasks(checkpointDir(getPiSessionDir(await resolveSessionWorkspacePath(p.resolve(resolveHome(project)),sessionId)), sessionId));
  });
  ipcMain.handle("turn-file-changes:undo", async (event, input: unknown) => {
    const { project, sessionId, id, file } = expectPayload(changeQuery.extend({ id: z.uuid(), file: z.string().min(1).optional() }), input);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window || !await changeSession(event, project, sessionId)) throw Error("Invalid session");
    const answer = await dialog.showMessageBox(window, {
      type: "warning", message: t("turnFileChanges.confirmUndo"), detail: file ?? project,
      buttons: [t("common.cancel"), t("turnFileChanges.undo")], defaultId: 0, cancelId: 0,
    });
    if (!answer.response) return 0;
    const manager = await changeSession(event, project, sessionId);
    if (!manager) throw Error("Invalid session");
    const directory = await resolveSessionWorkspacePath(p.resolve(resolveHome(project)), sessionId);
    const release = reserveGit(directory);
    try {
      if (gitBusy(directory)) throw Error("GIT_BUSY");
      const current = await changeSession(event, project, sessionId);
      if (!current || await resolveSessionWorkspacePath(p.resolve(resolveHome(project)), sessionId) !== directory) throw Error("Invalid session");
      if (gitBusy(directory)) throw Error("GIT_BUSY");
      return await undoRecordedChanges(current, directory, id, file);
    } finally { release(); }
  });
  ipcMain.handle("turn-file-changes:list", async (event, input: unknown) => {
    const { project, sessionId } = expectPayload(changeQuery, input);
    const manager = await changeSession(event, project, sessionId);
    return manager ? listTurnFileChanges(manager) : [];
  });
  ipcMain.handle("turn-file-changes:details", async (event, input: unknown) => {
    const { project, sessionId, id } = expectPayload(changeQuery.extend({ id: z.uuid() }), input);
    const manager = await changeSession(event, project, sessionId);
    return manager ? getTurnFileChangeDetails(manager, id) : [];
  });
  ipcMain.handle("conv:fork", async (event, input: unknown) => {
    const { id, entryId } = expectPayload(z.object({
      id: nonEmptyString.max(256),
      entryId: nonEmptyString.max(256),
    }), input);
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return { ok: false, reason: "source-unavailable" };
    const projectId = getWindowProjectId(window.id);
    const project = projectId ? projectService.get(projectId) : undefined;
    if (projectId && !project?.exists) return { ok: false, reason: "source-unavailable" };
    const settings = store.getSettings();
    const cwd = project?.path ?? p.resolve(resolveHome(settings.defaultProjectDir), "workspace");
    (await desktopSession(event, id, cwd)).guard();
    const binding=readWorkspaceBinding(p.resolve(resolveHome(cwd)),id);
    const result=await forkSession(id, entryId, cwd, title => title
      ? t("sessions.branchTitle", { title })
      : t("sessions.branchUntitled"), settings.chatPermissionMode);
    if(result.ok && binding)bindWorkspace(p.resolve(resolveHome(cwd)),result.sessionId,binding.key,binding.directory,binding.branch);
    return result;
  });
  // 子 Agent 会话消息(按 jsonl 路径读;前端查看 Agent 过程)
  ipcMain.handle("task:get-subagent-messages", (event, { sessionFile }) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const id = window ? getWindowProjectId(window.id) : undefined;
    const project = id ? projectService.get(id) : undefined;
    return getSubagentMessages(sessionFile, project?.exists ? project.path : undefined);
  });

  // shell:read-log — 读取后台命令输出日志(尾部 100KB 截断,弹层展示最近输出)。
  // 日志在 <项目>/.momentum/shell-logs/ 内——路径须在项目根内(防任意文件读取)。空串/缺省按无内容处理
  // 尾部读取实现与远程命令 shell.readLog 共用（services/shell-log.ts），只有路径校验这一层不同：
  //   这里路径来自渲染层→需项目根包含校验；手机那边只传 shellId，路径由 registry 给，天然受控。
  const logQuery = z.object({ logPath: z.string().max(4096) }).loose();
  ipcMain.handle("shell:read-log", (event, payload) => {
    const { logPath } = expectPayload(logQuery, payload);
    const root = projectRootContaining(logPath);
    if (!logPath || !root || !chatWorkspaceRoot(event, root)) return { content: "", truncated: false };
    return readShellLogTail(logPath);
  });
  ipcMain.handle("shell:reveal-in-folder", (event, payload) => {
    const { logPath } = expectPayload(logQuery, payload);
    const root = projectRootContaining(logPath);
    if (logPath && root && chatWorkspaceRoot(event, root) && fs.existsSync(logPath)) shell.showItemInFolder(logPath);
  });
  ipcMain.handle("conv:rename", (_e, { id, title, projectPath }) => {
    return sessionCall(_e, id, (_check, root) => {
      agentService.onSessionRenamed(id);
      return renameSession(id, title, root);
    }, projectPath, true);
  });
  ipcMain.handle("conv:autoName", async (event, input: unknown) => {
    const { id, projectPath } = expectPayload(z.object({ id: nonEmptyString.max(256), projectPath: pathString }), input);
    const root = p.resolve(resolveHome(projectPath));
    const workspace = p.resolve(resolveHome(store.getSettings().defaultProjectDir), "workspace");
    // The sidebar also lists projects other than the one currently open.
    if (event.senderFrame !== event.sender.mainFrame || (root !== workspace &&
      !projectService.list().some(project => project.exists !== false && p.resolve(resolveHome(project.path)) === root))) {
      return { ok: false, reason: "failed" };
    }
    const { guard } = await desktopSession(event, id, root, true);
    guard();
    const result = await autoNameSession(id, root, () => { guard(); return agentService.getNamingBackend(id); });
    if (result.ok) agentService.onSessionRenamed(id);
    return result;
  });
  ipcMain.handle("conv:delete", async (_e, { id, projectPath, clearMemories = false }) => {
    if (typeof clearMemories !== "boolean") throw new Error("Invalid memory deletion choice");
    const { guard } = await desktopSession(_e, id, projectPath);
    guard();
    // Step 1: gracefully interrupt and kill the chat
    const chat = agentService.findActiveChat(id);
    if (chat) await agentService.killChat(chat.chatId);
    // Step 2: brief delay for OS to reap the CLI subprocess, then
    //   delete the session file. Without the delay the SDK may
    //   recreate an empty file from a still-alive file descriptor.
    await new Promise((r) => setTimeout(r, 150));
    guard();
    const deleted = await deleteSession(id, projectPath);
    const owner = projectService.list().find(project => p.resolve(resolveHome(project.path)) === p.resolve(resolveHome(projectPath)));
    if (owner) squad.detach(owner.id, id);
    try { await agentService.memory.detach(id, clearMemories, projectPath); }
    catch(error) { throw new Error(`会话记录已删除，但记忆关联更新未完成，请在记忆设置检查：${(error as Error).message}`); }
    return deleted;
  });
  ipcMain.handle("conv:togglePin", (event, { id }) => sessionCall(event, id, () => togglePin(id), undefined, true));
  ipcMain.handle("conv:archiveSession", (event, { sessionId }) =>
    sessionCall(event, sessionId, () => archiveSession(sessionId), undefined, true));
  ipcMain.handle("conv:unarchiveSession", (event, { sessionId }) =>
    sessionCall(event, sessionId, () => unarchiveSession(sessionId)));
  ipcMain.handle("pin:get", (event, { sessionId }) => sessionCall(event, sessionId, () => getPins(sessionId)));
  ipcMain.handle("pin:set", (event, { sessionId, pins }) => sessionCall(event, sessionId, () => setPins(sessionId, pins)));
  ipcMain.handle("session-cache:read", (event, { sessionId }) => sessionCall(event, sessionId, () => readCache(sessionId)));
  ipcMain.handle("session-cache:write", async (event, { sessionId, data }) => {
    const { guard } = await desktopSession(event, sessionId);
    guard();
    // 权限模式变更走会话创建互斥锁（session-permission-gate）：与 sendMessage 的「创建+登记」
    // 串行化——创建期间到达的切档提交排队到会话登记之后，schedulePermissionToolRebuild
    // 不再因「会话尚未登记」落空；reload 内已开始的扩展加载按提交前的模式完成，随后关闭。
    if (data && typeof data === "object" && !Array.isArray(data) && (data as { permissionMode?: unknown }).permissionMode !== undefined) {
      const previous = readCache(sessionId)?.permissionMode;
      try {
        await applySessionPermissionTransition(sessionId, data, agentService, guard);
      } finally {
        const current = readCache(sessionId)?.permissionMode;
        if (current !== previous) broadcast("agent:permission-mode-changed", { sessionId, mode: normalizePermissionMode(current) });
      }
      return;
    }
    writeClientCache(sessionId, data);
  });
  ipcMain.handle("session-cache:delete", (event, { sessionId }) => sessionCall(event, sessionId, () => resetClientCache(sessionId)));

  ipcMain.handle("git:detect", () => detectGit());
  ipcMain.handle("node:detect", () => detectNode());
  ipcMain.handle("codegraph:detect", () => detectCodegraph());

  // env:* — 环境自检与依赖安装（引导流程 / 启动自检共用同一引擎）
  // 不走权限系统：这些是**产品自身的前置依赖**，不是 AI 提出的操作；命令由 provisioning/plan 白名单生成，
  // 提权交给系统弹窗（Linux pkexec → polkit / Windows UAC）。
  const environment = createEnvironmentController({
    probe: probeEnvironment,
    resetBeforeCheck: async () => {
      if (process.platform === "win32") {
        resetWindowsRuntimeProbe();
        (await import("./services/windows-node-runtime")).resetManagedNodeProbe();
      }
      await resetSandboxState();
    },
    settleRepair: async result => {
      // Retain the verified portable runtime cache on success.
      if (!result.ok && process.platform === "win32") resetWindowsRuntimeProbe();
      if (result.ok || process.platform === "win32") await resetSandboxState();
    },
    publish: snapshot => broadcast("env:changed", snapshot),
  });
  ipcMain.handle("env:state", () => environment.state());
  ipcMain.handle("env:probe", () => environment.probe());
  ipcMain.handle("env:retest", () => environment.probe(true));
  ipcMain.handle("env:install", (_event, payload: unknown) => {
    const { ids } = expectPayload(z.object({ ids: z.array(z.string()).min(1).max(3) }), payload);
    if (process.platform === "win32" && !WINDOWS_SANDBOX_ENABLED && ids.includes("winSandbox")) {
      throw new Error("Windows 系统沙盒已暂停，暂不安装或重新配置。");
    }
    return environment.repair(ids, !ids.includes("winSandbox"), (progress, signal) =>
      installDependencies(ids, progress, {}, signal));
  });
  ipcMain.handle("env:fixUserns", () => environment.repair(["userns"], true, (progress, signal) =>
    fixUserns(progress, {}, signal)));
  ipcMain.handle("env:cancel", () => environment.cancel());

  // Startup probes must never download or unpack developer tools.
  setTimeout(() => {
    void environment.probe();
    if (process.platform === "win32") {
      void import("./services/windows-node-runtime").then(m => m.resolveNodeRuntime())
        .catch(error => console.warn("[provisioning] Node 检测失败", error));
    }
  }, 1500);

  // appearance:* — 渲染层上报「当前生效主题」（单一真相源：theme-store 设置 data-theme 的同一处）
  // 主进程据此切换 macOS Dock 图标；其它平台在 applyDockIcon 内安全跳过
  ipcMain.handle("appearance:set-effective", guard(
    z.object({ theme: z.enum(["light", "dark"]) }).loose(),
    ({ theme }) => {
      applyDockIcon(theme);
      return { ok: true };
    },
  ));

  ipcMain.handle("settings:piImport", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ sourceDir: z.string().optional(), apply: z.boolean().optional(), probe: z.boolean().optional() }), input);
    const config = await getNativeConfig(store);
    // 真导入要读原生视图做 provider 冲突判定，必须等运行时（否则只看到文件里的 provider）；
    // probe 是零 IO 的目录存在性检查，别为它付一次 SDK 加载。
    if (data.probe !== true) await config.getRuntime();
    const result = await config.importPi(data.sourceDir ?? p.join(os.homedir(), ".pi", "agent"), data.apply === true, data.probe === true);
    if (data.apply && !data.probe && result.mcpServers > 0) reloadMcpTools();
    return result;
  });
  ipcMain.handle("settings:getUiLanguage", () => getUiLanguageState(store));

  // settings:*
  ipcMain.handle("agent:nativeAiModels", async (_event, scope?: "chat") => {
    const runtime = await (await getNativeConfig(store)).getRuntime();
    const available = (provider: string) => runtime.hasConfiguredAuth(provider);
    return {
      chat: runtime.getModels().filter(model => model.api !== "pi-virtual" && available(model.provider)).map(model => ({ provider: model.provider, model: model.id, name: model.name })),
      image: scope === "chat" ? [] : (await runtime.getAvailableOfType("image")).map(model => ({ provider: model.provider, model: model.id, name: model.name })),
    };
  });
  ipcMain.handle("settings:get", async () => {
    // 只等「配置就绪」（读文件 + 一次性迁移），**不等模型运行时**：后者要加载整个 Pi SDK，
    // Windows 冷启动实测 7~10 秒，曾把首屏设置读取整条卡在这里。运行时未就绪时
    // NativeConfig.view() 按文件降级，运行时建好后由 settings:nativeReady 广播让界面重取。
    await getNativeConfig(store);
    return store.getSettings();
  });
  // 原生设置（供应商/模型/思考等级）首次投影完整后广播一次：首屏那次 settings:get 用的是
  // 按文件降级的视图（运行时还没建），这里让渲染层重取一次，把降级结果换成完整结果。
  setNativeRuntimeReadyNotifier(() => broadcast("settings:nativeReady", true));
  ipcMain.handle("settings:set", async (_e, { key, value }) => {
    if (key === "composerPredictions" || key === "composerPredictionModel") {
      const settings = store.getSettings();
      if (key === "composerPredictions") settings.composerPredictions = z.boolean().parse(value);
      else settings.composerPredictionModel = predictionModelSchema.parse(value);
      store.saveSettings(settings);
      cancelBackgroundPrediction();
      const preferences: PredictionSettings = {
        composerPredictions: settings.composerPredictions === true,
        composerPredictionModel: settings.composerPredictionModel ?? { mode: "session" },
      };
      broadcastDesktop("settings:composerPredictions", preferences);
      return;
    }
    if (key === "uiLanguage") {
      if (!isUiLanguage(value)) throw new Error("Invalid UI language");
      const state = await saveUiLanguage(store, value);
      broadcast("settings:uiLanguageChanged", state);
      return state;
    }
    const config = await getNativeConfig(store);
    if (key === "nativeAi") await config.setNativeAi(value);
    else if (key === "apiProviders") await config.saveProviders(value);
    else if (key === "chatThinkingLevel") await config.setThinkingLevel(value);
    else if (key === "model") await config.setDefaultModel(z.string().min(1).parse(value));
    else if (key === "mobileConnectionGuideDismissed") {
      const settings = store.getSettings();
      settings.mobileConnectionGuideDismissed = z.boolean().parse(value);
      store.saveSettings(settings);
    }
    else if (key === "labsSeasonalMoments") {
      const settings = store.getSettings();
      settings.labsSeasonalMoments = normalizeSeasonalMoments(value);
      store.saveSettings(settings);
    }
    else {
      const settings = store.getSettings();
      (settings as unknown as Record<string, unknown>)[key] = value;
      store.saveSettings(settings);
    }
    if (key === "performanceMode") refreshWindowsWorkerIdleTimers();
    // 原生配置已完成保存和重载，更新已开会话所引用的模型参数。
    if (key === "apiProviders" || key === "nativeAi" || key === "model") agentService.memory.frontActivity();
    if (key === "apiProviders" || key === "nativeAi") {
      broadcastDesktop("squad:changed", { kind: "catalog" }, isWorkspaceWindow);
      // 已开会话的模型对象在创建时绑定,配置改动默认不生效 → 重建(输出中的会话跳过)
      try {
        await agentService.refreshActiveSessionsModel();
      } catch (e) {
        console.warn("[settings] 重建活跃会话模型失败:", (e as Error).message);
      }
    }
  });
  ipcMain.handle("settings:discoverModels", async (event, input: unknown) => {
    if (event.senderFrame !== event.sender.mainFrame) throw new Error("Invalid frame");
    return discoverProviderModels(z.object({
      baseUrl: z.string().max(2048), apiKey: z.string().max(8192),
      apiType: z.enum(["openai-completions", "openai-responses", "anthropic-messages"]),
    }).parse(input));
  });
  // 连接测试独立于模型目录，不需要凭据。
  // 入参用表单未保存的值(不读 store);连通不需要凭据,apiKey 不参与。
  ipcMain.handle("settings:testProvider", async (_e, input: unknown) => {
    const data = expectPayload(z.object({
      baseUrl: z.string().min(1, "不能为空"),
    }).loose(), input);
    return testProvider(data);
  });
  // 供应商账号登录(OAuth):登录/退出的凭据由 SDK 写入 auth.json,渲染层只驱动流程与看状态。
  // 交互往返:主→渲染 provider:authEvent(授权链接/设备码/待输入/进度)、渲染→主 provider:authInput
  // (提交某步输入) / provider:authCancel(中止流程)。
  ipcMain.handle("provider:authStatus", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ providerIds: z.array(z.string().min(1)).optional() }).loose(), input);
    return getProviderAuthStatus(store, data.providerIds);
  });
  ipcMain.handle("provider:authLogin", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ providerId: nonEmptyString, requestId: nonEmptyString.max(128) }).loose(), input);
    forgetAccountUsage(data.providerId);
    const result = await loginProvider(store, data.providerId, data.requestId);
    if (result.ok) {
      agentService.memory.frontActivity();
      forgetAccountUsage(data.providerId);
      broadcast("provider:authEvent", {providerId:data.providerId,requestId:data.requestId,event:{kind:"credentials_changed"}});
    }
    return result;
  });
  ipcMain.handle("provider:authInput", (_e, input: unknown) => {
    const data = expectPayload(z.object({ requestId: nonEmptyString.max(128), value: z.string() }).loose(), input);
    return respondAuthInput(data.requestId, data.value);
  });
  ipcMain.handle("provider:authCancel", (_e, input: unknown) => {
    const data = expectPayload(z.object({ requestId: nonEmptyString.max(128) }).loose(), input);
    return cancelAuthLogin(data.requestId);
  });
  ipcMain.handle("provider:authLogout", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ providerId: nonEmptyString }).loose(), input);
    forgetAccountUsage(data.providerId);
    const result = await logoutProvider(store, data.providerId);
    if (result.ok) {
      agentService.memory.frontActivity();
      forgetAccountUsage(data.providerId);
      broadcast("provider:authEvent", {providerId:data.providerId,requestId:"logout",event:{kind:"credentials_changed"}});
    }
    return result;
  });
  ipcMain.handle("provider:authOpenUrl", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ url: z.string().min(1) }).loose(), input);
    return openAuthUrl(data.url);
  });
  // 授权码步骤的「读取剪贴板」：回调端口被系统占掉时（Windows 常见），用户只能从浏览器
  // 地址栏复制那条 localhost:1455/... 链接；先复制再点按钮，比在窄输入框里手打/右键粘贴省事。
  // 只在用户点按钮时读一次，不做轮询——不碰剪贴板里的其它内容。
  ipcMain.handle("provider:authClipboard", () => clipboard.readText());
  // Codex（ChatGPT 订阅）额度与「手动重置」：走 ChatGPT 后端内部端点（无公开文档，失败即降级）。
  // 消耗重置**不可逆**，界面必须先二次确认；凭据沿用 auth.json 里已有的 Codex 登录。
  ipcMain.handle("provider:codexQuota", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ force: z.boolean().optional() }).loose(), input ?? {});
    const providers = store.getSettings().apiProviders;
    const config = Object.values(providers?.configs ?? {}).find(config => config.presetId === "openai-codex");
    if (!config) return {ok:false,reason:"no-credential"};
    const result = await accountUsage.query(config.id, data.force === true);
    return result.ok && result.codex ? {ok:true,quota:result.codex} : {ok:false,reason:!result.ok && result.reason === "auth" ? "reauth" : "network"};
  });
  ipcMain.handle("provider:codexConsumeReset", async (_e, input: unknown) => {
    const data = expectPayload(z.object({ creditId: z.string().min(1).optional() }).loose(), input ?? {});
    const { consumeCodexResetCredit } = await import("./services/codex-usage");
    const result = await consumeCodexResetCredit(store, data.creditId);
    if (result.code !== "error") {
      for (const config of Object.values(store.getSettings().apiProviders?.configs ?? {})) {
        if (config.presetId === "openai-codex") accountUsage.forget(config.id);
      }
    }
    return result;
  });
  ipcMain.handle("settings:fetchBalance", async () => {
    const settings = store.getSettings();
    const providers = settings.apiProviders;
    const activeId = providers?.current;
    const activeCfg = activeId ? providers?.configs?.[activeId] : undefined;
    // Retain the original DeepSeek-only contract; other supported accounts use provider:usage.
    if (!activeId || activeCfg?.presetId !== "deepseek") return null;
    const result = await accountUsage.query(activeId);
    return result.ok ? {balance_infos:result.rows.filter(row => row.unit === "money").map(row => ({currency:row.currency ?? "",total_balance:row.value ?? "",granted_balance:""}))} : null;
  });

  // project:saveProfile — 持久化项目产品类型规范(NewProjectDialog 创建时写入,
  // 初始化/重试仅同步仍由宿主拥有的规则形态段，不作为系统开发规范注入)
  ipcMain.handle("project:saveProfile", (_e, { projectPath, platformSpec, visualSelection }) => {
    try {
      if (!projectPath || (typeof platformSpec !== "string")) return { ok: false, error: "缺少参数" };
      const registeredRoot = projectRootContaining(projectPath);
      if (!registeredRoot || p.resolve(registeredRoot) !== p.resolve(projectPath)) throw new Error("Unknown project directory");
      if (!platformSpec) return { ok: false, error: "缺少参数" };
      const result = projectService.saveCreationProfile(projectPath, platformSpec, () => saveCreationProjectAssets(
        projectPath, platformSpec, visualSelection ? { ...visualSelection, locale: getUiLanguageState(store).locale } : undefined,
      ));
      return {ok:true,...result};
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  // task:read — read task.json and return tasks
  ipcMain.handle("task:read", (_e, { projectPath }) => {

const filePath = p.join(projectPath, "task.json");
      if (!fs.existsSync(filePath)) return { tasks: [] };
      const data = JSON.parse(fs.readFileSync(filePath, "utf-8"));
      return { tasks: (data.tasks || []).map((t: { id: number; title: string; description?: string; steps?: string[]; status?: string; attempts?: number }) => ({
        id: String(t.id),
        title: t.title,
        description: t.description || (t.steps ? t.steps.join("; ") : ""),
        command: "",
        status: t.status || "pending",
        attempts: t.attempts ?? 0,
      })) };
  });

  // file:saveUpload — save uploaded image to ~/.momentum/uploads/
  ipcMain.handle("file:saveUpload", async (_e, { name, data, preview = true }: { name: string; data: Uint8Array; preview?: boolean }) => {
    const uploadDir = p.join(emHome(), "uploads");
    await fs.promises.mkdir(uploadDir, { recursive: true });
    const timestamp = Date.now();
    const safeName = `${timestamp}-${name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
    const filePath = p.join(uploadDir, safeName);
    if (!(data instanceof Uint8Array)) throw new TypeError("Invalid upload");
    const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    await fs.promises.writeFile(filePath, buf, { flag: "wx" });
    const ext = p.extname(name).toLowerCase();
    const mime = IMAGE_MIME[ext] || "image/png";
    const result = { path: filePath, dataUrl: preview ? `data:${mime};base64,${buf.toString("base64")}` : "" };
    trackUpload(safeName, buf.length, { sender: _e.sender.id, displayName: name });
    return result;
  });

  // file:readUpload — read an uploaded file and return as data URL (for history restore)
  const uploadPreviewSchema = z.object({ filePath: pathString });
  ipcMain.handle("file:readUpload", guard(uploadPreviewSchema, async ({ filePath }) => {
    const preview = await readAttachmentPreview(filePath, true);
    return preview.kind === "image" ? preview.dataUrl : null;
  }));
  ipcMain.handle("file:previewAttachment", guard(uploadPreviewSchema, ({ filePath }) => readAttachmentPreview(filePath)));

  // file:readImage — 读取图片为 dataUrl，供内置图片查看器显示。
  // 为何不复用 file:readUpload：那个通道被硬限制在 ~/.momentum/uploads/（上传缓存目录）下，读不了项目内的图片。
  // 为何返回 dataUrl 而非让渲染层直接用 file://：dev 下页面源是 http://localhost，Chromium 会拦截 file:// 资源。
  // 为何要体积上限：整张图以 base64 一次性进内存 + 走 IPC，超大图（设计稿/打包产物）会同时拖垮两侧。
  ipcMain.handle("file:readImage", guard(z.object({ filePath: pathString }).loose(), (data) => {
    // 只放行图片扩展名，**不限项目根**：用户与 Mint 都会看项目外的图（桌面截图、下载目录、临时文件）。
    // 取舍：该通道因此能读任意路径的图片并 base64 返回（用户定：放宽，换可用性）；
    // 保底是另外三重校验——扩展名白名单、必须存在且是普通文件、体积上限。
    if (!isImagePath(data.filePath)) return null;
    const abs = p.resolve(resolveHome(data.filePath));
    if (pathHitsAny(abs, protectedCredentialPaths(), process.cwd())) return null;
    // 一次 stat 同时排掉「不存在」与「目录误标成 .png」两种情况（readFileSync 读目录会直接抛）
    const stat = fs.statSync(abs, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > PROJECT_IMAGE_MAX_BYTES) return null;
    const buf = fs.readFileSync(abs);
    const mime = IMAGE_MIME[p.extname(abs).toLowerCase()] || "image/png";
    return `data:${mime};base64,${buf.toString("base64")}`;
  }));

  // shell:exec — run a shell command in project directory, stream output。
  // 命令由 shell-service 统一放入标准模式 OS 沙盒；参数这里做类型/空值校验。
  ipcMain.handle("shell:cancel", (event, id: unknown) => {
    const job = shellJobs.get(event.sender.id);
    if (job && job.id === id) job.controller.abort();
  });
  ipcMain.handle("shell:exec", async (event, payload: unknown) => {
    const { projectPath, command, runId } = expectPayload(
      z.object({ projectPath: pathString, command: z.string().trim().min(1).max(32768), runId: z.string().min(1).max(80).optional() }).loose(),
      payload,
    );
    const sender = event.sender;
    const owner = sender.id;
    const root = p.resolve(resolveHome(projectPath));
    if (!projectService.list().some(project => p.resolve(resolveHome(project.path)) === root)) throw new Error("Unknown project directory");
    assertProjectAvailable(root);
    if (shellJobs.has(owner)) throw new Error("A command is already running");
    const controller = new AbortController();
    const stop = () => controller.abort();
    shellJobs.set(owner, { id: runId ?? "", root, controller });
    sender.once("destroyed", stop);
    sender.once("render-process-gone", stop);
    let reported = false;
    const output = (channel: string, line: string) => {
      if (sender.isDestroyed() || controller.signal.aborted) return;
      if (channel === "shell:stderr") reported = true;
      sender.send(channel, { runId, line });
    };
    try {
      const result = await execShell(root, command,
        line => output("shell:stdout", line), line => output("shell:stderr", line), controller.signal);
      if (result.stderr && !reported) output("shell:stderr", result.stderr);
      return { code: result.code, cancelled: controller.signal.aborted };
    } finally {
      sender.removeListener("destroyed", stop);
      sender.removeListener("render-process-gone", stop);
      shellJobs.delete(owner);
    }
  });

  // ── migration:* — 项目/会话迁移（发送端打包传输 + 接收端恢复） ──
  const mig = migrationService;
  // 接收端事件 → 前端(弹窗确认/进度/完成/失败)
  mig.on("message", (e) => broadcast("migration:event", e));
  // 发送端传输进度 → 前端(进度条)
  mig.on("send-progress", (e) => broadcast("migration:send-progress", e));
  // 发送端收到接收端回执 → 前端提示"已在对方设备恢复完成"
  mig.on("done", (e: { projectName?: string; projectPath?: string; transferId?: string }) => {
    broadcast("migration:receipt", { ok: true, ...e });
    // 注入系统消息给发起迁移的会话(Mint 主导场景下,Mint 能看到迁移结果并衔接下一步)
    if (e.projectPath) {
      const text = `迁移完成: 项目已在目标设备恢复成功。\n接收端已自动完成: 解压落位、会话恢复(cwd 已改写为对方路径)、通知对端 xMo。\n你可以告知用户迁移已完成,并提示在目标设备上继续开发。`;
      void listSessions(e.projectPath).then((sessions) => {
        if (sessions.length > 0) {
          agentService.injectSystemMessage(sessions[0]!.sessionId, text, "delegation");
        }
      }).catch((err) => {
        // 迁移结果已由上方 migration:receipt(ok:true) 送达前端;此处注入失败只影响
        // Mint 能否自动衔接下一步,不影响迁移本身——记日志跳过(会话已关闭属正常路径)
        console.error("[ipc] 迁移完成通知注入 Mint 会话失败:", err);
      });
    }
  });
  mig.on("failed", (e: { projectName?: string; failures?: string[]; projectPath?: string }) => {
    broadcast("migration:receipt", { ok: false, ...e });
    if (e.projectPath) {
      const detail = (e.failures?.length ?? 0) > 0 ? `\n未通过校验的文件: ${e.failures!.slice(0, 5).join(", ")}${(e.failures?.length ?? 0) > 5 ? "…" : ""}` : "";
      const text = `迁移失败: 目标设备恢复未成功${detail}。\n建议: 检查目标设备状态后重试迁移,或告知用户手动排查。`;
      void listSessions(e.projectPath).then((sessions) => {
        if (sessions.length > 0) {
          agentService.injectSystemMessage(sessions[0]!.sessionId, text, "delegation");
        }
      }).catch((err) => {
        // 失败原因已由上方 migration:receipt(ok:false) 送达前端;此处注入失败仅影响
        // Mint 能否看到失败上下文,不影响迁移结果展示——记日志跳过
        console.error("[ipc] 迁移失败通知注入 Mint 会话失败:", err);
      });
    }
  });
  // 迁移完成 → 注入系统消息给本机 Mint(接收端,对齐上下文继续开发)
  // 迁移完成 → 前端展示完成卡片 + 模板文案(用户复制发送给 Mint——迁移会话未打开,
  // 无法直接注入;由用户粘贴到会话即可对齐上下文)
  mig.on("completed", (e: { projectName: string; projectPath: string; originPath: string; fromName: string }) => {
    broadcast("migration:completed", e);
  });
  // 接收端确认/拒绝(弹窗)
  ipcMain.handle("migration:accept", (_e, { transferId, targetPath }) => mig.acceptTransfer(transferId, targetPath));
  ipcMain.handle("migration:reject", (_e, { transferId }) => { mig.rejectTransfer(transferId); return { ok: true }; });
  // 统一入口(纯手动):扫描 + 按选中清单打包 zip + 传输
  ipcMain.handle("migration:start", (_e, { projectPath, deviceId, selection }: { projectPath: string; deviceId: string; selection?: { files: string[]; sessions: string[] } }) =>
    mig.prepareAndTransfer(projectPath, deviceId, selection)
  );
  // 前端预览清单(与传输内部同一扫描实现)
  ipcMain.handle("migration:scan", (_e, { projectPath }) => mig.scanProject(projectPath));
  // 迁移忽略项(全局配置,.momentum/migration-ignore,类似 .gitignore)——读写原始文本(含注释)
  ipcMain.handle("migration:getIgnore", () => readIgnoreFileRaw());
  ipcMain.handle("migration:saveIgnore", (_e, { content }: { content: string }) => {
    saveIgnoreFileRaw(content);
    return { ok: true };
  });
  // 恢复默认:重置为内置模板并返回新内容
  ipcMain.handle("migration:resetIgnore", () => {
    saveIgnoreFileRaw(DEFAULT_IGNORE_CONTENT);
    return DEFAULT_IGNORE_CONTENT;
  });

  // ── device:* — 设备互联（mDNS 发现 + WS 配对连接） ──
  const net = networkService;
  // 事件 → 前端广播（devices-changed 由各前端轮询或推送;配对请求/上下线推送）
  net.on("pair-request", (req) => broadcast("device:pair-request", req));
  net.on("device-online", (d) => broadcast("device:online", d));
  net.on("device-offline", (d) => broadcast("device:offline", d));
  net.on("devices-changed", () => broadcast("device:changed", {}));

  ipcMain.handle("device:getSelf", () => net.getSelf());
  // Windows 防火墙放行提示(设备互联首次启动时,一次)
  net.once("firewall-hint", ({ port }: { port: number }) => {
    broadcast("device:firewall-hint", { port });
  });
  ipcMain.handle("device:listPaired", () => net.listPaired());
  ipcMain.handle("device:listDiscovered", () => net.listDiscovered());
  ipcMain.handle("device:setName", (_e, { name }) => net.setDeviceName(name));
  ipcMain.handle("device:startPair", () => { net.startPairMode(); return { ok: true }; });
  ipcMain.handle("device:stopPair", () => { net.stopPairMode(); return { ok: true }; });
  ipcMain.handle("device:manualScan", () => { net.rescan(); return { ok: true }; });
  ipcMain.handle("device:requestPair", (_e, { peer }) => net.requestPair(peer));
  ipcMain.handle("device:acceptPair", (_e, { peer }) => net.acceptPair(peer));
  ipcMain.handle("device:unpair", (_e, { id }) => { net.unpair(id); return { ok: true }; });
  ipcMain.handle("device:connect", (_e, { id }) => net.connectToDevice(id));
  // 预留:会话/项目迁移通道（网络层就绪,迁移逻辑后续实现）
  ipcMain.handle("device:sendMessage", (_e, { id, message }) => ({ ok: net.sendToDevice(id, message) }));

  // ── mobile-terminal:* — 手机局域网终端（二维码配对 + 加密命令通道） ──
  remoteTerminalService.on("pair-request", (request) => broadcast("mobile-terminal:pair-request", request));
  remoteTerminalService.on("pair-requests-changed", () => broadcast("mobile-terminal:pair-requests-changed", {}));
  remoteTerminalService.on("devices-changed", () => broadcast("mobile-terminal:devices-changed", {}));
  remoteTerminalService.on("error", (error: Error) => {
    broadcast("mobile-terminal:error", { message: error.message });
  });
  // Windows 防火墙放行提示：连接手机(47778)首次监听、手机网页(47779)首次监听及端口变更后都会发，
  // 故用 on 而非 once——否则只有第一条能广播出去。
  remoteTerminalService.on("firewall-hint", ({ port }: { port: number }) => {
    broadcast("device:firewall-hint", { port });
  });
  /**
   * 手机 App 通道开关。关闭时真正 close 监听、端口被释放，手机侧表现为连不上；
   * 打开时立刻重新监听（ensureStarted 幂等）。磁盘开关与运行状态分开存，界面才能区分
   * 「用户开了但端口被占」。
   */
  const mobileAppStatus = () => ({
    enabled: store.getSettings().mobileAppEnabled !== false,
    running: remoteTerminalService.isRunning(),
    port: remoteTerminalService.listeningPortNumber(),
    paired: remoteTerminalService.listDevices().length,
    online: remoteTerminalService.listDevices().filter((device) => device.online).length,
  });
  ipcMain.handle("mobile-terminal:get-status", () => mobileAppStatus());
  ipcMain.handle("mobile-terminal:set-enabled", async (_e, { enabled }: { enabled: boolean }) => {
    const settings = store.getSettings();
    const prev = settings.mobileAppEnabled !== false;
    settings.mobileAppEnabled = enabled;
    store.saveSettings(settings);
    try {
      // 端口是两条通道共享的：关掉 App 通道不一定要停监听（浏览器还开着就继续听），
      // 但 App 设备立刻失去准入并被断开。合成逻辑见 bridge-channel.syncBridge。
      await syncBridge(store, remoteTerminalService);
    } catch (error) {
      // 端口被占等原因起不来：回滚磁盘开关，避免「设置里是开、实际没在听」的半开状态
      const rollback = store.getSettings();
      rollback.mobileAppEnabled = prev;
      store.saveSettings(rollback);
      throw error;
    }
    broadcast("mobile-terminal:status-changed", mobileAppStatus());
    return mobileAppStatus();
  });
  ipcMain.handle("mobile-terminal:set-port", async (_e, { port }: { port: number }) => {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("端口需为 1024–65535 的整数");
    const settings = store.getSettings();
    // 两条通道各占一个端口，撞在一起只会得到系统的 EADDRINUSE（英文），提前说清楚
    if (port === (settings.mobileWebPort ?? 47_779)) throw new Error("两条通道不能使用同一个端口");
    const prev = settings.mobileAppPort ?? 47_778;
    const wasRunning = remoteTerminalService.isRunning();
    if (port === prev) return mobileAppStatus();
    settings.mobileAppPort = port;
    store.saveSettings(settings);
    try {
      await remoteTerminalService.setPort(port);
    } catch (error) {
      const rollback = store.getSettings();
      rollback.mobileAppPort = prev;
      store.saveSettings(rollback);
      // 端口被占等：setPort 已经 close 过监听，这里必须把旧端口听起来，
      // 否则「改端口失败」会顺带把通道关掉，界面停在 running=false 却仍是「已开启」。
      await remoteTerminalService.setPort(prev).catch(() => undefined);
      if (wasRunning && !remoteTerminalService.isRunning()) {
        await remoteTerminalService.ensureStarted().catch(() => undefined);
      }
      throw error;
    }
    broadcast("mobile-terminal:status-changed", mobileAppStatus());
    return mobileAppStatus();
  });
  ipcMain.handle("mobile-terminal:create-offer", (_e, args?: { host?: string }) => {
    // App 二维码只属于 App 通道。开关关着还签发，createPairingOffer 内部的 ensureStarted()
    // 会把刚被开关释放的 47778 又听起来——界面显示「已关闭」、端口却在监听。
    if (store.getSettings().mobileAppEnabled === false) throw new Error("请先开启手机 App 通道");
    return remoteTerminalService.createPairingOffer(args?.host);
  });
  ipcMain.handle("mobile-terminal:list-devices", () => remoteTerminalService.listDevices());
  ipcMain.handle("mobile-terminal:list-pending", () => remoteTerminalService.listPendingPairs());
  ipcMain.handle("mobile-terminal:rename-device", (_e, { deviceId, name }: { deviceId: string; name: string }) =>
    ({ ok: remoteTerminalService.renameDevice(deviceId, name) }));
  ipcMain.handle("mobile-terminal:accept-pair", (_e, { requestId }: { requestId: string }) => ({ ok: remoteTerminalService.acceptPair(requestId) }));
  ipcMain.handle("mobile-terminal:reject-pair", (_e, { requestId }: { requestId: string }) => ({ ok: remoteTerminalService.rejectPair(requestId) }));
  ipcMain.handle("mobile-terminal:revoke", (_e, { deviceId }: { deviceId: string }) => ({ ok: remoteTerminalService.revokeDevice(deviceId) }));
  ipcMain.handle("mobile-terminal:revoke-mlin-chat", (_e, { deviceId, pairedAt }: { deviceId: string; pairedAt: number }) =>
    ({ ok: remoteTerminalService.revokeMlinChat(deviceId, pairedAt) }));

  // ── mobile-web:* — 手机浏览器访问：只管静态 HTTP 服务的开关/端口/状态 ──
  // 配对与设备列表一律复用上面的 mobile-terminal:*，不重造；浏览器设备 deviceId 以 web- 开头。
  ipcMain.handle("mobile-web:get-status", () => mobileWebController.getStatus());
  // 无参：生成独立配对 offer 并登记短码表，只回 {code, expiresAt} 给二维码用。
  ipcMain.handle("mobile-web:create-pair-link", () => mobileWebController.createPairLink());
  ipcMain.handle("mobile-web:set-enabled", guard(
    z.object({ enabled: z.boolean() }).loose(),
    ({ enabled }) => mobileWebController.setEnabled(enabled),
  ));
  ipcMain.handle("mobile-web:set-port", guard(
    z.object({ port: z.number().int().min(MOBILE_WEB_MIN_PORT).max(MOBILE_WEB_MAX_PORT) }).loose(),
    ({ port }) => mobileWebController.setPort(port),
  ));

  // 启动时:已配对设备自动连接（保持常驻心跳）
  net.startKeepalive();

  // 热补丁只重载窗口，仍需等手机发起的对话、待授权任务及后台命令结束。
  const anyProject = () => true;
  return () => agentService.getRunningSessionIds().length > 0 || agentService.hasRunningProjectWork(anyProject)
    || squad.hasRunningProjectWork(anyProject) || shellJobs.size > 0 || hasRunningProjectProcess(anyProject);
}
