import { gitWorkbenchApi } from "./git-workbench-api";
import { installChatFileActivation } from "./chat-file-activation";
import type { ChatFileLinkAction, ChatFileLinkResult } from "../shared/chat-file-link";
import { desktopCodec, type DesktopFrame } from "../shared/desktop-stream";
import { createStreamMetrics } from "./stream-metrics";
import type { UiLanguageState } from "../shared/i18n/locale";
import type { MlinConfigPatch, MlinScheduleInput, MlinStatus } from "../shared/mlin";
import type { SessionForkResult } from "../shared/session-fork";
import type { SessionTitleResult } from "../shared/session-title";
import type { SquadApi, SquadChange } from "../shared/squad";
import type { TurnFileChangesApi } from "../shared/turn-file-changes";
import type { TrayCloseRequest, TrayCloseResponse } from "../shared/window-tray";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { UpdateAction, UpdateCheckResult, UpdateSnapshot } from "../shared/app-update";
import { buildPerformanceProfileForMode, readPerformanceMode, type PerformanceProfile } from "../shared/performance-profile";

function readArgValue(prefix: string): string | undefined {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const initialPerfMode = readPerformanceMode(readArgValue("--momentum-perf-mode="));
const initialPerfTotalMemRaw = Number(readArgValue("--momentum-total-mem-mib="));
const initialPerfTotalMemMiB = Number.isFinite(initialPerfTotalMemRaw) && initialPerfTotalMemRaw > 0 ? initialPerfTotalMemRaw : 8192;
const initialPerformanceProfile: PerformanceProfile = buildPerformanceProfileForMode(initialPerfMode, initialPerfTotalMemMiB);

const receivedText = new Set<string>();
if (typeof window !== "undefined") window.addEventListener("hashchange", () => ipcRenderer.send("app:diagnostic-fault", "navigation"));
const decoder = desktopCodec();
const streamMetrics = createStreamMetrics();
let streamSample: ReturnType<typeof streamMetrics.take> | undefined;
const streamListeners = new Set<(event: unknown) => void>();
ipcRenderer.on("agent:stream", (_event, packet: DesktopFrame) => {
  streamMetrics.record(packet);
  const event = decoder.decode(packet);
  if (!event) return;
  if (event.type === "turn_start") receivedText.delete(event.sessionId);
  if (event.partial && !receivedText.has(event.sessionId) && event.blocks?.some(b => b.type === "text")) {
    if (receivedText.size >= 128) receivedText.clear();
    receivedText.add(event.sessionId);
    ipcRenderer.send("app:diagnostic-fault", "stream.received", event.sessionId);
    const sessionId = event.sessionId;
    if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() =>
      ipcRenderer.send("app:diagnostic-fault", "stream.frame", sessionId));
  }
  for (const listener of streamListeners) {
    try { listener(event); } catch (error) { console.error("[stream]", error); }
  }
});

/** 与 main/services/mobile-web-service.ts 的 MobileWebStatus 对齐。 */
interface MobileWebStatusShape {
  enabled: boolean;
  port: number;
  running: boolean;
  lanAddresses: string[];
  onlineWebDevices: number;
  /** 47778（手机 App 通道）是否在听：浏览器接入依赖它，网页开关不替它启动 */
  bridgeReady: boolean;
}

/** 与 main/services/wechat-controller.ts 的 WechatStatus 对齐（只声明渲染层用得到的字段）。 */
interface WechatStatusShape {
  enabled: boolean;
  connected: boolean;
  accountId: string | null;
  hasCredentials: boolean;
  running: boolean;
  lastError: string | null;
  lastInboundAt: number | null;
  loggingIn: boolean;
  login:
    | { state: "idle" }
    | { state: "waiting"; qrContent: string }
    | { state: "scanned" }
    | { state: "need-verify-code" }
    | { state: "refreshing"; attempt: number }
    | { state: "failed"; reason: string }
    | { state: "cancelled" };
  projectId: string | null;
  accounts: Array<{ accountId: string; userId: string; savedAt: string }>;
}

const consumeChatFileActivation = installChatFileActivation(window);

contextBridge.exposeInMainWorld("electronAPI", {
  performanceMetrics: {
    takeStream: () => {
      streamSample = streamMetrics.take();
      return { streamEventsPerSecond: streamSample.streamEventsPerSecond };
    },
    reportRenderer: (summary: Record<string, unknown>) => {
      if (!streamSample || !summary || typeof summary !== "object") return;
      const packet = streamSample;
      streamSample = undefined;
      const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
      ipcRenderer.send("metrics:renderer", { ...packet, markdownParseMs: number(summary.markdownParseMs),
        reactCommitMs: number(summary.reactCommitMs), paintLagMs: number(summary.paintLagMs), longTaskCount: number(summary.longTaskCount) });
    },
  },
  squad: {
    image: ref => ipcRenderer.invoke("squad:image", ref),
    openMonitor: () => ipcRenderer.invoke("squad:monitor"),
    prepare: project => ipcRenderer.invoke("squad:prepare", project),
    commit: command => ipcRenderer.invoke("squad:commit", command),
    settings: () => ipcRenderer.invoke("squad:settings"),
    catalog: () => ipcRenderer.invoke("squad:catalog"),
    workspaces: () => ipcRenderer.invoke("squad:workspaces"),
    openWorkspace: key => ipcRenderer.invoke("squad:open-workspace", key),
    fileAction: (messageId, index, action) => ipcRenderer.invoke("squad:file-action", { messageId, index, action }),
    actionFile: (actionId, action) => ipcRenderer.invoke("squad:action-file", { actionId, action }),
    actionDiff: actionId => ipcRenderer.invoke("squad:action-diff", actionId),
    history: (id, page,sessionId?:string) => ipcRenderer.invoke("squad:history", { id, page },sessionId),
    revisions: (id, page) => ipcRenderer.invoke("squad:revisions", { id, page }),
    preview: id => ipcRenderer.invoke("squad:preview", id),
    recommend: id => ipcRenderer.invoke("squad:recommend", id),
    channels: () => ipcRenderer.invoke("squad:channels"),
    pickMaterials: id => ipcRenderer.invoke("squad:pick-materials", id),
    artifact: id => ipcRenderer.invoke("squad:artifact", id),
    mlinPending: () => ipcRenderer.invoke("squad:mlin-pending"),
    exportFile: id => ipcRenderer.invoke("squad:export", id),
    room: page => ipcRenderer.invoke("squad:room", page),
    questions: (query, page) => ipcRenderer.invoke("squad:questions", { query, page }),
    questionPage: sequence => ipcRenderer.invoke("squad:question-page", sequence),
    tasks: (page, filter, search) => ipcRenderer.invoke("squad:tasks", { page, filter, search }),
    detail: id => ipcRenderer.invoke("squad:detail", id),
    receipts: project => ipcRenderer.invoke("squad:receipts", project),
    pending: () => ipcRenderer.invoke("squad:pending"),
    linkedCount: target => ipcRenderer.invoke("squad:linked-count", target),
    onChanged: callback => {
      const listener = (_event: Electron.IpcRendererEvent, change: SquadChange) => callback(change);
      ipcRenderer.on("squad:changed", listener);
      return () => ipcRenderer.removeListener("squad:changed", listener);
    },
  } satisfies SquadApi,
  chatHtmlPreview: {
    open: (html: string) => ipcRenderer.invoke("chat-html-preview:open", html) as Promise<string>,
    close: (url: string) => ipcRenderer.invoke("chat-html-preview:close", url) as Promise<void>,
  },
  platform: process.platform,
  performanceProfile: initialPerformanceProfile,
  window: {
    openProject: (projectId: string, sessionId?: string, init?: boolean) => ipcRenderer.invoke("window:open-project", { projectId, sessionId, init }),
    focusProject: (projectId: string) => ipcRenderer.invoke("window:focus-project", { projectId }) as Promise<boolean>,
    newWindow: () => ipcRenderer.invoke("window:new"),
    openMlin: (showActivity?: boolean) => ipcRenderer.invoke("window:open-mlin", showActivity === true),
  },
  editor: {
    open: (filePath?: string) => ipcRenderer.invoke("editor:open", filePath),
    onOpenPrototype: (callback: (data: { projectPath: string; filePath?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { projectPath: string; filePath?: string }) => callback(data);
      ipcRenderer.on("editor:open-prototype", handler);
      return () => ipcRenderer.removeListener("editor:open-prototype", handler);
    },
  },
  dialog: {
    openDirectory: () => ipcRenderer.invoke("dialog:openDirectory"),
  },
  project: {
    ...gitWorkbenchApi(ipcRenderer),
    history: (id: string, limit: number, skip?: number, tip?: string, sessionId?: string, query?: string) => ipcRenderer.invoke("project:history",id,limit,skip,tip,sessionId,query),
    historyBranches: (id: string,sessionId?:string) => ipcRenderer.invoke("project:history-branches",id,sessionId),
    historyWorkspaces: (id:string,sessionId?:string) => ipcRenderer.invoke("project:history-workspaces",id,sessionId),
    historyWorkspaceChanges: (id:string,key:string,sessionId?:string) => ipcRenderer.invoke("project:history-workspace-changes",id,key,sessionId),
    historyWorkspaceProject: (id:string,key:string,sessionId?:string) => ipcRenderer.invoke("project:history-workspace-project",id,key,sessionId),
    historyDetail: (id: string, commit: string,sessionId?:string) => ipcRenderer.invoke("project:history-detail",id,commit,sessionId),
    historyFileDiff: (id: string, commit: string, filePath: string, sessionId?: string) => ipcRenderer.invoke("project:history-file-diff",id,commit,filePath,sessionId),
    hasGit: (id: string) => ipcRenderer.invoke("project:has-git", id),
    desk: (request: import("../shared/workbench").DeskAction) => ipcRenderer.invoke("project:desk", request),
    workspaceLocation: (id:string,sid?:string)=>ipcRenderer.invoke("project:workspace-location",id,sid),
    workspacePrepare: (id:string,choice:import("../shared/workspace-choice").WorkspaceChoice,nonce?:string)=>ipcRenderer.invoke("project:workspace-prepare",id,choice,nonce),
    workspaceIsManaged:(id:string,key:string)=>ipcRenderer.invoke("project:workspace-managed",id,key),
    workspaceDeleteBranch:(id:string,branch:string)=>ipcRenderer.invoke("project:branch-remove",id,branch),
    workspaceRemove: (id:string,key:string)=>ipcRenderer.invoke("project:workspace-remove",id,key),
    interrupted: (project: string, sessionId: string) => ipcRenderer.invoke("project:interrupted", { project, sessionId }),
    list: () => ipcRenderer.invoke("project:list"),
    create: (opts: { name: string; path: string; directoryName?: string; kind?: "blank" }) => ipcRenderer.invoke("project:create", opts),
    checkDir: (dir: string, name: string, projectName?: string) => ipcRenderer.invoke("project:check-dir", { dir, name, projectName }) as Promise<{
      conflict: boolean; resumeProject?: { id: string; path: string; directoryName: string };
    }>,
    openedInWindows: () => ipcRenderer.invoke("project:opened-in-windows") as Promise<string[]>,
    reportActiveChat: (route: string | undefined, projectId: string | null) =>
      ipcRenderer.send("project:active-chat", { route, projectId }),
    delete: (id: string) => ipcRenderer.invoke("project:delete", { id }),
    deleteCompletely: (id: string, expectedPath: string) => ipcRenderer.invoke("project:delete-completely", { id, expectedPath }) as Promise<void>,
    get: (id: string) => ipcRenderer.invoke("project:get", { id }),
    update: (id: string, patch: { name?: string; path?: string }) => ipcRenderer.invoke("project:update", { id, patch }),
    relocate: (id: string) => ipcRenderer.invoke("project:relocate", { id }),
    import: (dirPath: string) => ipcRenderer.invoke("project:import", { dirPath }),
    inspectDrop: (paths: string[]) => ipcRenderer.invoke("project:inspect-drop", { paths }) as Promise<{ directory?: string }>,
    renameExec: (oldPath: string, newName: string) => ipcRenderer.invoke("project:rename-exec", { oldPath, newName }) as Promise<{ ok: boolean; error?: string }>,
    saveProfile: (projectPath: string, platformSpec: string, visualSelection?: import("../shared/visual-design/spec").VisualSelection) => ipcRenderer.invoke("project:saveProfile", { projectPath, platformSpec, visualSelection }),
  },
  file: {
    chatDelivery: (project: string, path: string, action: import("../shared/project-deliveries").ChatDeliveryAction,sessionId?:string) =>
      ipcRenderer.invoke("file:chatDelivery", { project, path, action,sessionId }),
    openChatFileLink: async (project: string, path: string, sessionId?: string, action: ChatFileLinkAction = "open"): Promise<ChatFileLinkResult> => {
      if (!consumeChatFileActivation(path, action)) return { kind: "error", reason: "restricted" };
      return ipcRenderer.invoke("file:openChatFileLink", { project, path, sessionId, action });
    },
    readTree: (dirPath: string) => ipcRenderer.invoke("file:readTree", { dirPath }),
    previewDocument: (filePath: string) => ipcRenderer.invoke("file:previewDocument", { filePath }),
    readContent: (filePath: string, textOnly?: boolean) => ipcRenderer.invoke("file:readContent", { filePath, textOnly }),
    writeContent: (filePath: string, content: string, expectedHash: string) =>
      ipcRenderer.invoke("file:writeContent", { filePath, content, expectedHash }),
    createFile: (filePath: string, content?: string) =>
      ipcRenderer.invoke("file:createFile", { filePath, content: content ?? "" }),
    createFolder: (dirPath: string) =>
      ipcRenderer.invoke("file:createFolder", { dirPath }),
    saveUpload: (name: string, data: Uint8Array, preview = true) => ipcRenderer.invoke("file:saveUpload", { name, data, preview }) as Promise<{ path: string; dataUrl: string }>,
    readUpload: (filePath: string) => ipcRenderer.invoke("file:readUpload", { filePath }) as Promise<string | null>,
    previewAttachment: (filePath: string) => ipcRenderer.invoke("file:previewAttachment", { filePath }) as Promise<import("../shared/attachment-preview").AttachmentPreview>,
    readImage: (filePath: string) => ipcRenderer.invoke("file:readImage", { filePath }) as Promise<string | null>,
    getPathForFile: (file: File) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return "";
      }
    },
  },
  todos: {
    list: (projectPath: string) => ipcRenderer.invoke("todos:list", { projectPath }),
    add: (projectPath: string, title: string, note?: string, source?: "mlin") => ipcRenderer.invoke("todos:add", { projectPath, title, note, source }),
    update: (projectPath: string, id: number, title?: string, note?: string) =>
      ipcRenderer.invoke("todos:update", { projectPath, id, title, note }),
    toggle: (projectPath: string, id: number) => ipcRenderer.invoke("todos:toggle", { projectPath, id }),
    remove: (projectPath: string, id: number) => ipcRenderer.invoke("todos:remove", { projectPath, id }),
    onChanged: (callback: (data: { projectPath: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { projectPath: string }) => callback(data);
      ipcRenderer.on("todos:changed", handler);
      return () => ipcRenderer.removeListener("todos:changed", handler);
    },
  },
  git: {
    detect: () => ipcRenderer.invoke("git:detect"),
  },
  nodeRuntime: {
    detect: () => ipcRenderer.invoke("node:detect"),
  },
  codegraph: {
    detect: () => ipcRenderer.invoke("codegraph:detect"),
  },
  env: {
    state: () => ipcRenderer.invoke("env:state"),
    probe: () => ipcRenderer.invoke("env:probe"),
    retest: () => ipcRenderer.invoke("env:retest"),
    install: (ids: string[]) => ipcRenderer.invoke("env:install", { ids }),
    fixUserns: () => ipcRenderer.invoke("env:fixUserns"),
    cancel: () => ipcRenderer.invoke("env:cancel"),
    onChanged: (callback: (state: import("../shared/environment").EnvironmentState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: import("../shared/environment").EnvironmentState) => callback(state);
      ipcRenderer.on("env:changed", handler);
      return () => { ipcRenderer.removeListener("env:changed", handler); };
    },
  },
  testPrediction: (request: import("../shared/composer-prediction").PredictionTestRequest): Promise<import("../shared/composer-prediction").PredictionResult> =>
    ipcRenderer.invoke("agent:test-prediction", request),
  predictionUi: (sessionId: string, state: import("../shared/composer-prediction").PredictionUiEvent): Promise<void> =>
    ipcRenderer.invoke("agent:prediction-ui", sessionId, state),
  predictNext: (request: import("../shared/composer-prediction").PredictionRequest): Promise<string> =>
    ipcRenderer.invoke("agent:predict-next", request),
  cancelPrediction: (requestId: string): Promise<void> => ipcRenderer.invoke("agent:cancel-prediction", requestId),
  optimizePrompt: (request: import("../shared/prompt-optimization").PromptOptimizationRequest): Promise<string> =>
    ipcRenderer.invoke("agent:optimize-prompt", request),
  cancelPromptOptimization: (id: string): Promise<void> => ipcRenderer.invoke("agent:cancel-prompt-optimization", id),
  voiceInput: {
    configured: () => ipcRenderer.invoke("settings:voice-input-configured"),
    canReuseDeepSeekKey: () => ipcRenderer.invoke("settings:voice-input-can-reuse-deepseek-key"),
    useDeepSeekKey: () => ipcRenderer.invoke("settings:voice-input-use-deepseek-key"),
    saveKey: (key: string) => ipcRenderer.invoke("settings:voice-input-save-key", key),
    onConfigured: (listener: (configured: boolean) => void) => {
      const update = (_event: Electron.IpcRendererEvent, configured: boolean) => listener(configured);
      ipcRenderer.on("settings:voice-input-changed", update);
      return () => ipcRenderer.removeListener("settings:voice-input-changed", update);
    },
    transcribe: (id: string, wav: ArrayBuffer) => ipcRenderer.invoke("voice-input:transcribe", id, wav),
    cancel: (id: string) => ipcRenderer.invoke("voice-input:cancel", id),
  },
  webAccess: {
    get: () => ipcRenderer.invoke("settings:web-access"),
    update: (change: import("../shared/web-access").WebAccessChange) => ipcRenderer.invoke("settings:web-access-update", change),
    canReuseDeepSeekKey: () => ipcRenderer.invoke("settings:web-access-can-reuse-deepseek-key"),
    useDeepSeekKey: () => ipcRenderer.invoke("settings:web-access-use-deepseek-key"),
  },
  projectDeliveries: { list: (project: string, offset: number) => ipcRenderer.invoke("project-deliveries:list", { project, offset }) },
  chatDiagram: {
    render: (source: string) => ipcRenderer.invoke("chat-diagram:render", source) as Promise<{ svg: string; summary: string }>,
  },
  memory: {
    searchKnowledge: (input: { query: string; projectId?: string; history?: boolean; offset?: number }) => ipcRenderer.invoke("memory:knowledge-search", input),
    knowledgeRevisions: (key: string, projectId?: string) => ipcRenderer.invoke("memory:knowledge-revisions", { key, ...(projectId ? { projectId } : {}) }),
    readDocument: (projectId?: string) => ipcRenderer.invoke("memory:read-document", projectId ? { projectId } : undefined),
    readEditableDocument: (projectId?: string) => ipcRenderer.invoke("memory:read-editable-document", projectId ? { projectId } : undefined),
    saveDocument: (content: string, hash: string, projectId?: string) => ipcRenderer.invoke("memory:save-document", projectId ? { content, hash, projectId } : { content, hash }),
    onChanged: (callback: (settings?: import("../shared/memory").MemorySettings, session?: { sessionId: string; mode: import("../shared/memory").MemoryMode }) => void) => { const handler = (_event: Electron.IpcRendererEvent, payload: { settings?: import("../shared/memory").MemorySettings; session?: { sessionId: string; mode: import("../shared/memory").MemoryMode } }) => callback(payload?.settings,payload?.session); ipcRenderer.on("memory:changed", handler); return () => ipcRenderer.removeListener("memory:changed", handler); },
    state: (projectPath?: string) => ipcRenderer.invoke("memory:state", { projectPath }),
    configure: (patch: Parameters<import("../shared/memory").MemoryApi["configure"]>[0]) => ipcRenderer.invoke("memory:configure", patch),
    sessionMode: (sessionId: string, mode?: import("../shared/memory").MemoryMode) => ipcRenderer.invoke("memory:session-mode", { sessionId, mode }),
  } satisfies import("../shared/memory").MemoryApi,
  conv: {
    list: (projectPath: string, options?: { includePreview?: boolean }) =>
      ipcRenderer.invoke("conv:list", { projectPath, includePreview: options?.includePreview }),
    listDesign: (projectPath: string) => ipcRenderer.invoke("conv:listDesign", { projectPath }) as Promise<Array<{ sessionId: string; title: string; createdAt: number; updatedAt: number; pinnedAt?: number; archivedAt?: number }>>,
    get: (id: string, projectPath: string) => ipcRenderer.invoke("conv:get", { id, projectPath }),
    messages: (id: string, projectPath: string) => ipcRenderer.invoke("conv:messages", { id, projectPath }),
    fork: (id: string, entryId: string) => ipcRenderer.invoke("conv:fork", { id, entryId }) as Promise<SessionForkResult>,
    rename: (id: string, title: string, projectPath: string) => ipcRenderer.invoke("conv:rename", { id, title, projectPath }),
    autoName: (id: string, projectPath: string) => ipcRenderer.invoke("conv:autoName", { id, projectPath }) as Promise<SessionTitleResult>,
    designSessions: () => ipcRenderer.invoke("conv:design-sessions") as Promise<string[]>,
    delete: (id: string, projectPath: string, clearMemories = false) => ipcRenderer.invoke("conv:delete", { id, projectPath, clearMemories }),
    togglePin: (id: string) => ipcRenderer.invoke("conv:togglePin", { id }),
    archiveSession: (sessionId: string) => ipcRenderer.invoke("conv:archiveSession", { sessionId }),
    unarchiveSession: (sessionId: string) => ipcRenderer.invoke("conv:unarchiveSession", { sessionId }),
  },
  pin: {
    get: (sessionId: string) => ipcRenderer.invoke("pin:get", { sessionId }) as Promise<Array<{ id: string; content: string; title: string; x: number; y: number; width?: number; height?: number; colorIdx?: number; minimized?: boolean; edge?: "left" | "right"; createdAt: number }>>,
    set: (sessionId: string, pins: Array<{ id: string; content: string; title: string; x: number; y: number; width?: number; height?: number; colorIdx?: number; minimized?: boolean; edge?: "left" | "right"; createdAt: number }>) => ipcRenderer.invoke("pin:set", { sessionId, pins }),
  },
  win: {
    trayReady:(ready:boolean)=>ipcRenderer.invoke("win:tray-ready",ready) as Promise<void>,
    respondToTray:(response:TrayCloseResponse)=>ipcRenderer.invoke("win:tray-respond",response) as Promise<void>,
    onTrayPrompt:(callback:(request:TrayCloseRequest|null)=>void)=>{
      const listener=(_event:unknown,request:TrayCloseRequest|null)=>callback(request);
      ipcRenderer.on("win:tray-prompt",listener);
      return ()=>ipcRenderer.removeListener("win:tray-prompt",listener);
    },
    minimize: () => ipcRenderer.invoke("win:minimize"),
    maximize: () => ipcRenderer.invoke("win:maximize"),
    close: () => ipcRenderer.invoke("win:close"),
    isMaximized: () => ipcRenderer.invoke("win:isMaximized") as Promise<boolean>,
    onMaximizedChanged: (callback: (maximized: boolean) => void) => {
      const listener = (_e: unknown, maximized: boolean) => callback(maximized);
      ipcRenderer.on("win:maximized-changed", listener);
      return () => ipcRenderer.removeListener("win:maximized-changed", listener);
    },
  },
  turnFileChanges: {
    undo: (project, sessionId, id, file) => ipcRenderer.invoke("turn-file-changes:undo", { project, sessionId, id, file }),
    list: (project, sessionId) => ipcRenderer.invoke("turn-file-changes:list", { project, sessionId }),
    details: (project, sessionId, id) => ipcRenderer.invoke("turn-file-changes:details", { project, sessionId, id }),
    onChange: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, change: { projectPath: string; sessionId: string }) => callback(change);
      ipcRenderer.on("turn-file-changes:changed", listener);
      return () => ipcRenderer.removeListener("turn-file-changes:changed", listener);
    },
  } satisfies TurnFileChangesApi,
  composerDrafts: {
    read: (key: string) => ipcRenderer.invoke("composer-draft:read", key) as Promise<string>,
    save: (key: string, text: string) => ipcRenderer.invoke("composer-draft:save", { key, text }) as Promise<void>,
    move: (from: string, to: string) => ipcRenderer.invoke("composer-draft:move", { from, to }) as Promise<string>,
  },
  sessionCache: {
    read: (sessionId: string) => ipcRenderer.invoke("session-cache:read", { sessionId }),
    write: (sessionId: string, data: Record<string, unknown>) => ipcRenderer.invoke("session-cache:write", { sessionId, data }),
    delete: (sessionId: string) => ipcRenderer.invoke("session-cache:delete", { sessionId }),
  },
  settings: {
    getUiLanguage: () => ipcRenderer.invoke("settings:getUiLanguage") as Promise<UiLanguageState>,
    onComposerPredictions: (callback: (settings: import("../shared/composer-prediction").PredictionSettings) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, settings: import("../shared/composer-prediction").PredictionSettings) => callback(settings);
      ipcRenderer.on("settings:composerPredictions", handler);
      return () => ipcRenderer.removeListener("settings:composerPredictions", handler);
    },
    onUiLanguageChanged: (callback: (state: UiLanguageState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: UiLanguageState) => callback(state);
      ipcRenderer.on("settings:uiLanguageChanged", handler);
      return () => ipcRenderer.removeListener("settings:uiLanguageChanged", handler);
    },
    piImport: (input: { sourceDir?: string; apply?: boolean; probe?: boolean } = {}) => ipcRenderer.invoke("settings:piImport", input),
    get: () => ipcRenderer.invoke("settings:get"),
    /** 原生设置（供应商/模型/思考等级）首次投影完整后触发一次：首屏那次 settings:get 是降级视图。 */
    onNativeReady: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("settings:nativeReady", handler);
      return () => ipcRenderer.removeListener("settings:nativeReady", handler);
    },
    set: (key: string, value: unknown) => ipcRenderer.invoke("settings:set", { key, value }),
    setLastProject: (projectId: string) => ipcRenderer.invoke("settings:set-last-project", { projectId }),
    discoverModels: (input: import("../shared/provider-test").ModelDiscoveryInput) =>
      ipcRenderer.invoke("settings:discoverModels", input) as Promise<import("../shared/provider-test").ModelDiscoveryResult>,
    testProvider: (input: { baseUrl: string; apiKey: string; model?: string; apiType?: string; verifyKey?: boolean }) => ipcRenderer.invoke("settings:testProvider", input),
    fetchBalance: () => ipcRenderer.invoke("settings:fetchBalance") as Promise<{ balance_infos?: { currency: string; total_balance: string; granted_balance: string }[] } | null>,
  },
  /** 桌面通知：主进程裁决开关/聚焦/去重并弹系统通知，返回本次归本窗口播放的提示音 */
  notify: {
    dispatch: (request: { key: string; kind: "turn" | "permission" | "question"; title: string; body?: string }) =>
      ipcRenderer.invoke("notify:dispatch", request) as Promise<{ notified: boolean; sound: import("../shared/notifications").NotificationSound }>,
  },
  // 供应商账号登录（OAuth）：凭据落盘与刷新在 SDK，这里只驱动流程与查状态
  provider: {
    authStatus: (providerIds?: string[]) =>
      ipcRenderer.invoke("provider:authStatus", { providerIds }) as Promise<Array<{
        providerId: string; name: string; supportsOAuth: boolean;
        type: "api_key" | "oauth" | null; hasCredential: boolean; source?: string;
      }>>,
    authLogin: (providerId: string, requestId: string) =>
      ipcRenderer.invoke("provider:authLogin", { providerId, requestId }) as Promise<{ ok: boolean; canceled?: boolean; error?: string }>,
    authLogout: (providerId: string) =>
      ipcRenderer.invoke("provider:authLogout", { providerId }) as Promise<{ ok: boolean; error?: string }>,
    authInput: (requestId: string, value: string) =>
      ipcRenderer.invoke("provider:authInput", { requestId, value }) as Promise<boolean>,
    authCancel: (requestId: string) =>
      ipcRenderer.invoke("provider:authCancel", { requestId }) as Promise<boolean>,
    openAuthUrl: (url: string) => ipcRenderer.invoke("provider:authOpenUrl", { url }) as Promise<boolean>,
    readClipboard: () => ipcRenderer.invoke("provider:authClipboard") as Promise<string>,
    usage: (providerId: string, force = false, cachedOnly = false) => ipcRenderer.invoke("provider:usage", {providerId,force,cachedOnly}) as Promise<import("../shared/provider-usage").AccountUsageResult>,
    codexQuota: (force = false) =>
      ipcRenderer.invoke("provider:codexQuota", { force }) as Promise<
        | { ok: true; quota: unknown }
        | { ok: false; reason: "no-credential" | "reauth" | "network" | "unsupported" }
      >,
    codexConsumeReset: (creditId?: string) =>
      ipcRenderer.invoke("provider:codexConsumeReset", { creditId }) as Promise<
        { code: "reset" | "nothing_to_reset" | "no_credit" | "already_redeemed" | "error"; windowsReset?: number; error?: string }
      >,
    onAuthEvent: (callback: (data: { requestId: string; providerId: string; event: unknown }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { requestId: string; providerId: string; event: unknown }) => callback(data);
      ipcRenderer.on("provider:authEvent", handler);
      return () => ipcRenderer.removeListener("provider:authEvent", handler);
    },
  },
  task: {
    read: (projectPath: string) => ipcRenderer.invoke("task:read", { projectPath }),
    getSubagentMessages: (sessionFile: string) =>
      ipcRenderer.invoke("task:get-subagent-messages", { sessionFile }),
  },
  shell: {
    exec: (projectPath: string, command: string, runId?: string) => ipcRenderer.invoke("shell:exec", { projectPath, command, runId }),
    cancel: (runId: string) => ipcRenderer.invoke("shell:cancel", runId),
    onStdout: (callback: (data: { line: string; runId?: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { line: string; runId?: string }) => callback(data);
      ipcRenderer.on("shell:stdout", handler);
      return () => ipcRenderer.removeListener("shell:stdout", handler);
    },
    onStderr: (callback: (data: { line: string; runId?: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { line: string; runId?: string }) => callback(data);
      ipcRenderer.on("shell:stderr", handler);
      return () => ipcRenderer.removeListener("shell:stderr", handler);
    },
    readLog: (logPath: string) => ipcRenderer.invoke("shell:read-log", { logPath }),
    revealInFolder: (filePath: string) => ipcRenderer.invoke("shell:reveal-in-folder", { logPath: filePath }),
  },
  skill: {
    list: (projectPath?: string) => ipcRenderer.invoke("skill:list", { projectPath }),
    import: (source: string, name?: string, overwrite?: boolean) => ipcRenderer.invoke("skill:import", { source, name, overwrite }) as Promise<{ ok: boolean; error?: string; name?: string; path?: string }>,

    get: (skillPath: string) => ipcRenderer.invoke("skill:get", { skillPath }),
    toggle: (name: string, enabled: boolean) => ipcRenderer.invoke("skill:toggle", { name, enabled }),
    createManaged: (name: string, description: string, body: string, projectPath?: string) =>
      ipcRenderer.invoke("skill:createManaged", { name, description, body, projectPath }),
    updateManaged: (name: string, description?: string, body?: string) =>
      ipcRenderer.invoke("skill:updateManaged", { name, description, body }),
    deleteManaged: (name: string) => ipcRenderer.invoke("skill:deleteManaged", { name }),
    delete: (skillPath: string, projectPath?: string) => ipcRenderer.invoke("skill:delete", { skillPath, projectPath }),
    getStats: () => ipcRenderer.invoke("skill:getStats"),
  },
  piExtension: {
    list: (projectPath?: string) => ipcRenderer.invoke("pi-extension:list", { projectPath }),
    approve: (id: string, fingerprint: string, enabled: boolean, projectPath?: string) =>
      ipcRenderer.invoke("pi-extension:approve", { id, fingerprint, enabled, projectPath }),
    reveal: (id: string, projectPath?: string) => ipcRenderer.invoke("pi-extension:reveal", { id, projectPath }),
    onError: (callback: (error: { extensionPath: string; event: string; error: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, error: { extensionPath: string; event: string; error: string }) => callback(error);
      ipcRenderer.on("pi-extension:error", handler);
      return () => ipcRenderer.removeListener("pi-extension:error", handler);
    },
    onPrompt: (callback: (request: { id: string; kind: "select" | "confirm" | "input"; title: string; message?: string; options?: string[] }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, request: { id: string; kind: "select" | "confirm" | "input"; title: string; message?: string; options?: string[] }) => callback(request);
      ipcRenderer.on("pi-extension:prompt", handler);
      return () => ipcRenderer.removeListener("pi-extension:prompt", handler);
    },
    onPromptExpired: (callback: (id: string) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { id: string }) => callback(data.id);
      ipcRenderer.on("pi-extension:prompt-expired", handler);
      return () => ipcRenderer.removeListener("pi-extension:prompt-expired", handler);
    },
    answerPrompt: (id: string, value?: string | boolean) => ipcRenderer.invoke("pi-extension:prompt-answer", { id, value }),
    onNotice: (callback: (notice: { message: string; type: "info" | "warning" | "error" }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, notice: { message: string; type: "info" | "warning" | "error" }) => callback(notice);
      ipcRenderer.on("pi-extension:notice", handler);
      return () => ipcRenderer.removeListener("pi-extension:notice", handler);
    },
  },
  mcp: {
    list: (projectPath?: string) => ipcRenderer.invoke("mcp:list", { projectPath }),
    toggle: (name: string, enabled: boolean) => ipcRenderer.invoke("mcp:toggle", { name, enabled }),
    requiredKeys: () => ipcRenderer.invoke("mcp:requiredKeys") as Promise<Record<string, Record<string, string>>>,
    // 配置管理：增删改 + 测试 + 状态 + 重试 + 项目级审批
    save: (name: string, cfg: { type: "stdio" | "http" | "sse"; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; timeout?: number; oauth?: boolean; callbackPort?: number; description?: string; cwd?: string; requestTimeoutSeconds?: number; exposure?: "codemode" | "deferred" | "direct" | "hidden"; toolExposure?: Record<string, "codemode" | "deferred" | "direct" | "hidden"> }, scope?: "user" | "project" | "project-compat", projectPath?: string) =>
      ipcRenderer.invoke("mcp:save", { name, cfg, scope, projectPath }) as Promise<{ ok: boolean; error?: string; overwritten?: boolean }>,
    delete: (name: string, scope?: "user" | "project" | "project-compat", projectPath?: string) =>
      ipcRenderer.invoke("mcp:delete", { name, scope, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    get: (name: string, scope?: "user" | "project" | "project-compat", projectPath?: string) =>
      ipcRenderer.invoke("mcp:get", { name, scope, projectPath }) as Promise<{ type: "stdio" | "http" | "sse"; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; timeout?: number; oauth?: boolean; callbackPort?: number; description?: string; cwd?: string; requestTimeoutSeconds?: number; exposure?: "codemode" | "deferred" | "direct" | "hidden"; toolExposure?: Record<string, "codemode" | "deferred" | "direct" | "hidden"> } | null>,
    configPath: () => ipcRenderer.invoke("mcp:configPath") as Promise<string>,
    status: (projectPath?: string) => ipcRenderer.invoke("mcp:status", { projectPath }) as Promise<Array<{ name: string; state: "connected" | "connecting" | "failed" | "disabled" | "pending" | "idle" | "disconnected" | "needs-auth" | "closed"; toolCount?: number; error?: string }>>,
    test: (cfg: { type: "stdio" | "http" | "sse"; command?: string; args?: string[]; env?: Record<string, string>; url?: string; headers?: Record<string, string>; timeout?: number; oauth?: boolean; callbackPort?: number; description?: string; cwd?: string; requestTimeoutSeconds?: number; exposure?: "codemode" | "deferred" | "direct" | "hidden"; toolExposure?: Record<string, "codemode" | "deferred" | "direct" | "hidden"> }, projectPath?: string) => ipcRenderer.invoke("mcp:test", { cfg, projectPath }) as Promise<{ ok: boolean; error?: string; toolCount?: number }>,
    login: (name: string, projectPath?: string) => ipcRenderer.invoke("mcp:login", { name, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    logout: (name: string, projectPath?: string) => ipcRenderer.invoke("mcp:logout", { name, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    retry: (name: string, projectPath?: string) => ipcRenderer.invoke("mcp:retry", { name, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    approve: (name: string, projectPath: string) => ipcRenderer.invoke("mcp:approve", { name, projectPath }) as Promise<void>,
    importText: (text: string) => ipcRenderer.invoke("mcp:importText", { text }) as Promise<{ ok: boolean; error?: string; message?: string; notes?: string[] }>,
  },
  upload: {
    stats: (sortBy?: "time" | "size") => ipcRenderer.invoke("upload:stats", { sortBy }),
    clean: (filenames: string[]) => ipcRenderer.invoke("upload:clean", { filenames }),
    cleanAll: () => ipcRenderer.invoke("upload:cleanAll"),
    openDir: () => ipcRenderer.invoke("upload:openDir"),
  },
  issue: {
    onChanged: (callback: (data: { projectPath: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { projectPath: string }) => callback(data);
      ipcRenderer.on("issue:changed", handler);
      return () => ipcRenderer.removeListener("issue:changed", handler);
    },
    list: (projectPath: string) => ipcRenderer.invoke("issue:list", { projectPath }),
    add: (projectPath: string, title: string, module: string) => ipcRenderer.invoke("issue:add", { projectPath, title, module }),
    setStatus: (projectPath: string, id: string, status: string) => ipcRenderer.invoke("issue:set-status", { projectPath, id, status }),
    update: (projectPath: string, id: string, patch: { title?: string; module?: string }) => ipcRenderer.invoke("issue:update", { projectPath, id, patch }),
    delete: (projectPath: string, id: string) => ipcRenderer.invoke("issue:delete", { projectPath, id }),
  },
  process: {
    detect: (projectPath: string) => ipcRenderer.invoke("process:detect", { projectPath }),
    saveRunJson: (projectPath: string, runnables: unknown[]) => ipcRenderer.invoke("process:save-run-json", { projectPath, runnables }),
    askRepair: (projectPath: string, summary: string) => ipcRenderer.invoke("process:ask-repair", { projectPath, summary }) as Promise<boolean>,
    start: (projectPath: string, commandId: string, port?: number) => ipcRenderer.invoke("process:start", { projectPath, commandId, port }),
    stop: (commandId: string, projectPath: string) => ipcRenderer.invoke("process:stop", { commandId, projectPath }),
    restart: (projectPath: string, commandId: string) => ipcRenderer.invoke("process:restart", { projectPath, commandId }),
    status: (commandId: string, projectPath?: string) => ipcRenderer.invoke("process:status", { commandId, projectPath }),
    runningIds: (projectPath?: string) => ipcRenderer.invoke("process:running-ids", { projectPath }),
    checkPort: (port: number) => ipcRenderer.invoke("process:checkPort", { port }),
    killPort: (port: number) => ipcRenderer.invoke("process:killPort", { port }),
    onOutput: (callback: (data: { projectPath: string; commandId: string; line: string; stream: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: Parameters<typeof callback>[0]) => callback(data);
      ipcRenderer.on("process:output", handler);
      return () => ipcRenderer.removeListener("process:output", handler);
    },
    onStatusChanged: (callback: (data: { projectPath: string; commandId: string; running: boolean; ready?: boolean }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: Parameters<typeof callback>[0]) => callback(data);
      ipcRenderer.on("process:status-changed", handler);
      return () => ipcRenderer.removeListener("process:status-changed", handler);
    },
    onRunJsonChanged: (callback: (data: { projectPath: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { projectPath: string }) => callback(data);
      ipcRenderer.on("process:run-json-changed", handler);
      return () => ipcRenderer.removeListener("process:run-json-changed", handler);
    },
  },
  app: {
    getVersion: () => ipcRenderer.invoke("app:get-version") as Promise<string>,
    support: {
      uiPatch: {
        ready: () => ipcRenderer.invoke("app:ui-patch-ready"),
        onPrepare: prepare => {
          const handler = async (_event: Electron.IpcRendererEvent, ticket: string) => {
            let safe = false;
            try { safe = await prepare() === true; }
            catch { safe = false; }
            ipcRenderer.send("app:ui-patch-prepared", ticket, safe);
          };
          ipcRenderer.on("app:ui-patch-prepare", handler);
          return () => { ipcRenderer.removeListener("app:ui-patch-prepare", handler); };
        },
      },
      updatePreferences: patch => ipcRenderer.invoke("app:update-preferences", patch),
      diagnostics: action => ipcRenderer.invoke("app:diagnostics", action),
      exportLogs: (hours, note) => ipcRenderer.invoke("app:export-logs", hours, note),
      revealLogs: () => ipcRenderer.invoke("app:reveal-logs"),
      reportFault: (kind, stack) => ipcRenderer.send("app:diagnostic-fault", kind, stack?.slice(0, 2048)),
    } satisfies import("../shared/app-update").SupportApi,
    checkUpdate: () => ipcRenderer.invoke("app:check-update") as Promise<UpdateCheckResult>,
    getUpdateState: () => ipcRenderer.invoke("app:get-update-state") as Promise<UpdateSnapshot>,
    updateAction: (version: string, action: UpdateAction) => ipcRenderer.invoke("app:update-action", version, action) as Promise<boolean>,
    clearUpdateCache: () => ipcRenderer.invoke("app:clear-update-cache") as Promise<{ cleaned: string[]; errors: string[] }>,
    updateCacheSize: () => ipcRenderer.invoke("app:update-cache-size") as Promise<number>,
    openUpdateCache: () => ipcRenderer.invoke("app:open-update-cache"),
    onUpdateStatus: (callback: (data: UpdateSnapshot) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: UpdateSnapshot) => callback(data);
      ipcRenderer.on("app:update-status", handler);
      return () => ipcRenderer.removeListener("app:update-status", handler);
    },
  },
  appearance: {
    // 主题上报：渲染层写 data-theme 的同一处调用；macOS 下主进程据此切换 Dock 图标
    setEffective: (theme: "light" | "dark") =>
      ipcRenderer.invoke("appearance:set-effective", { theme }) as Promise<{ ok: boolean }>,
  },
  tab: {
    save: (data: unknown) => ipcRenderer.invoke("tab:save", data),
    restore: () => ipcRenderer.invoke("tab:restore") as Promise<{ tabs: Array<{ id: string; type: string; title: string; titleKey?: string; filePath?: string; sessionId?: string; isDesigner?: boolean; mdView?: "preview" | "source" }>; activeTabId: string | null } | null>,
  },
  agent: {
    prepareSandboxDraft: (input: { projectPath: string; tabId: string; token: string; sessionId?: string; mode: "standard" | "readonly" | "full" }) =>
      ipcRenderer.invoke("sandbox:prepare-draft", input) as Promise<{ state: "ready" | "skipped" | "cancelled" | "failed"; error?: string }>,
    cancelSandboxDraft: (tabId: string, token: string) => ipcRenderer.invoke("sandbox:cancel-draft", { tabId, token }) as Promise<void>,
    getSandboxPreparation: (sessionId: string) => ipcRenderer.invoke("sandbox:session-status", { sessionId }) as Promise<{ preparationId: string; state: "preparing" | "ready" | "failed" | "stopping" | "stopped"; error?: string } | undefined>,
    onSandboxDraftProgress: (callback: (data: { tabId: string; token: string; state: "stopping" }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { tabId: string; token: string; state: "stopping" }) => callback(data);
      ipcRenderer.on("sandbox:draft-progress", handler);
      return () => ipcRenderer.removeListener("sandbox:draft-progress", handler);
    },
    formAssist: (request: import("../shared/form-assist").FormAssistRequest) => ipcRenderer.invoke("agent:form-assist", request) as Promise<string>,
    cancelFormAssist: (requestId: string) => ipcRenderer.invoke("agent:cancel-form-assist", { requestId }) as Promise<void>,
    nativeAiModels: (scope?: "chat") => ipcRenderer.invoke("agent:nativeAiModels", scope),
    runWorker: (projectPath: string, prompt: string) =>
      ipcRenderer.invoke("agent:runWorker", { projectPath, prompt }),
    sendMessage: (projectPath: string, message: string, opts?: { sessionId?: string | null; workspaceKey?:string; workspaceProjectId?:string; permissionMode?: string; model?: string; provider?: string; memoryMode?: import("../shared/memory").MemoryMode; images?: Array<{ type: "image"; data: string; mimeType: string }>; thinkingLevel?: string; systemPayload?: { customType: string; content: string; display: boolean; details: Record<string, unknown> }; tabId?: string }) =>
      ipcRenderer.invoke("agent:sendMessage", { projectPath, message, ...opts }),
    steer: (sessionId: string, text: string, images?: Array<{ type: "image"; data: string; mimeType: string }>, tabId?: string) =>
      ipcRenderer.invoke("agent:steer", { sessionId, text, images, tabId }),
      stopDelegation: (delegationId: string, taskIndex: number) =>
        ipcRenderer.invoke("agent:stop-delegation", { delegationId, taskIndex }),
    getDelegations: (sessionId: string) =>
      ipcRenderer.invoke("agent:delegations", { sessionId }),
    getRunningState: () =>
      ipcRenderer.invoke("agent:running-state"),
    stopShell: (shellId: string) =>
      ipcRenderer.invoke("agent:stop-shell", { shellId }),
    followUp: (sessionId: string, text: string) =>
      ipcRenderer.invoke("agent:followUp", { sessionId, text }),
    queueMessage: (sessionId: string, draft: import("../shared/chat-message-queue").ChatQueueSubmission, id?: string) =>
      ipcRenderer.invoke("agent:queue-message", { sessionId, draft, id }) as Promise<boolean>,
    readChatQueue: (sessionId: string) =>
      ipcRenderer.invoke("agent:read-chat-queue", sessionId) as Promise<import("../shared/chat-message-queue").ChatQueueItem[]>,
    actOnChatQueue: (sessionId: string, id: string, action: import("../shared/chat-message-queue").ChatQueueAction) =>
      ipcRenderer.invoke("agent:chat-queue-action", { sessionId, id, action }) as Promise<import("../shared/chat-message-queue").ChatQueueDraft | boolean>,
    onChatQueue: (callback: (snapshot: import("../shared/chat-message-queue").ChatQueueSnapshot) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: import("../shared/chat-message-queue").ChatQueueSnapshot) => callback(snapshot);
      ipcRenderer.on("agent:chat-queue", listener);
      return () => ipcRenderer.removeListener("agent:chat-queue", listener);
    },
    compact: (sessionId: string) =>
      ipcRenderer.invoke("agent:compact", { sessionId }),
    activate: (sessionId: string, projectPath: string) =>
      ipcRenderer.invoke("agent:activate", { sessionId, projectPath }),
    setThinkingLevel: (sessionId: string, level: string) =>
      ipcRenderer.invoke("agent:setThinkingLevel", { sessionId, level }),
    cycleModel: (sessionId: string, direction?: "forward" | "backward") =>
      ipcRenderer.invoke("agent:cycleModel", { sessionId, direction }),
    setActiveTools: (sessionId: string, toolNames: string[]) =>
      ipcRenderer.invoke("agent:setActiveTools", { sessionId, toolNames }),
    respondAsk: (requestId: string, answers: Array<{ questionId: string; values: string[] }> | null) =>
      ipcRenderer.invoke("agent:ask-response", { requestId, answers }),
    onAskRequest: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:ask-request", handler);
      return () => ipcRenderer.removeListener("agent:ask-request", handler);
    },
    onAskClosed: (callback: (data: { requestId: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { requestId: string }) => callback(data);
      ipcRenderer.on("agent:ask-closed", handler);
      return () => ipcRenderer.removeListener("agent:ask-closed", handler);
    },
    onTodos: (callback: (data: { sessionId: string; todos: Array<{ content: string; status: "pending" | "in_progress" | "completed"; startedAt?: number; waiting?: boolean }> }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; todos: Array<{ content: string; status: "pending" | "in_progress" | "completed"; startedAt?: number; waiting?: boolean }> }) => callback(data);
      ipcRenderer.on("agent:todos", handler);
      return () => ipcRenderer.removeListener("agent:todos", handler);
    },
    abort: (runId: string, opts?: { clearQueue?: boolean; rewind?: boolean; allowContinue?: boolean }) => ipcRenderer.invoke("agent:abort", { runId, ...opts }) as Promise<{ rewound: boolean; stopTimedOut?: boolean; resumable?: boolean }>,
    rewindToNode: (sessionId: string, entryId: string, target?: "entry" | "prompt", projectPath?: string) => ipcRenderer.invoke("agent:rewindToNode", { sessionId, entryId, target, projectPath }) as Promise<{ ok: boolean; error?: string; promptEntryId?: string }>,
    setEntryInContext: (sessionId: string, entryId: string, inContext: boolean, projectPath?: string) => ipcRenderer.invoke("agent:setEntryInContext", { sessionId, entryId, inContext, projectPath }) as Promise<{ ok: boolean; error?: string }>,
    imageRetryCandidates: (sessionId: string, failedEntryId: string, projectPath?: string) => ipcRenderer.invoke("agent:imageRetryCandidates", { sessionId, failedEntryId, projectPath }) as Promise<{ ok: boolean; error?: string; candidates?: Array<{ entryId: string; imageCount: number; encodedBytes: number; preview: string; timestamp: number }> }>,
    contextImageStats: (sessionId: string, projectPath?: string) => ipcRenderer.invoke("agent:contextImageStats", { sessionId, projectPath }) as Promise<{ ok: boolean; error?: string; candidates?: Array<{ entryId: string; imageCount: number; encodedBytes: number; preview: string; timestamp: number }>; encodedBytes?: number; maxRequestBytes?: number }>,
    removeContextImages: (sessionId: string, selectedEntryIds: string[], projectPath?: string) => ipcRenderer.invoke("agent:removeContextImages", { sessionId, selectedEntryIds, projectPath }) as Promise<{ ok: boolean; error?: string; reloadRequired?: boolean; removedBytes?: number; removedImages?: number }>,
    prepareImageRetry: (sessionId: string, failedEntryId: string, selectedEntryIds: string[], omitCurrentImages: boolean, projectPath?: string) => ipcRenderer.invoke("agent:prepareImageRetry", { sessionId, failedEntryId, selectedEntryIds, omitCurrentImages, projectPath }) as Promise<{ ok: boolean; error?: string; reloadRequired?: boolean; removedBytes?: number; removedImages?: number }>,
    setModel: (sessionId: string, model: string, provider?: string) => ipcRenderer.invoke("agent:setModel", { sessionId, model, provider }) as Promise<void>,
    chatStatus: (sessionId: string) => ipcRenderer.invoke("agent:chatStatus", { sessionId }),
    /** 忙碌态兜底：busy=主进程登记的占用态（唯一判据），sdkIdle 仅供日志排查 */
    busyState: (sessionId: string) => ipcRenderer.invoke("agent:busyState", { sessionId }) as Promise<import("../shared/agent-status").AgentBusyState>,
    getBufferedStream: (sessionId: string) => ipcRenderer.invoke("agent:getBufferedStream", { sessionId }) as Promise<unknown[]>,
    killChat: (chatId: string) => ipcRenderer.invoke("agent:killChat", { chatId }) as Promise<void>,
    killSession: (sessionId: string) => ipcRenderer.invoke("agent:kill-session", { sessionId }) as Promise<void>,
    reclaimChat: (sessionId: string) => ipcRenderer.invoke("agent:reclaim-chat", { sessionId }) as Promise<void>,
    cancelReclaim: (sessionId: string) => ipcRenderer.invoke("agent:cancel-reclaim", { sessionId }) as Promise<void>,
    onChatClosed: (callback: (data: { sessionId: string }) => void) => {
      const handler = (_e: Electron.IpcRendererEvent, data: { sessionId: string }) => callback(data);
      ipcRenderer.on("agent:chat-closed", handler);
      return () => ipcRenderer.removeListener("agent:chat-closed", handler);
    },
    getPiProviders: () => ipcRenderer.invoke("agent:getPiProviders") as Promise<Array<{ id: string; name: string; baseUrl?: string }>>,
    getPiModels: (providerName: string) => ipcRenderer.invoke("agent:getPiModels", { providerName }) as Promise<Array<{ id: string; name: string; contextWindow: number }>>,
    getPiProviderInfo: (providerName: string) => ipcRenderer.invoke("agent:getPiProviderInfo", { providerName }) as Promise<{ name: string; baseUrl?: string; apis: string[] } | null>,
    getThinkingLevels: (sessionId: string) => ipcRenderer.invoke("agent:getThinkingLevels", { sessionId }) as Promise<{ level?: string; available?: string[] } | null>,
    getModelThinkingSupport: (modelId: string, provider?: string, intrinsic?: boolean) => ipcRenderer.invoke("agent:getModelThinkingSupport", { modelId, provider, intrinsic }) as Promise<string[] | null>,
    getModelInfo: (modelId: string, provider?: string) => ipcRenderer.invoke("agent:getModelInfo", { modelId, provider }) as Promise<{ name: string; contextWindow: number; maxTokens: number } | null>,
    sessionStats: (sessionId: string, projectPath?: string) => ipcRenderer.invoke("agent:sessionStats", { sessionId, projectPath }) as Promise<Record<string, unknown> | null>,
    onStream: (callback: (event: unknown) => void) => {
      streamListeners.add(callback);
      return () => { streamListeners.delete(callback); };
    },
    onStderr: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:stderr", handler);
      return () => ipcRenderer.removeListener("agent:stderr", handler);
    },
    onExit: (callback: (data: { runId: string; code: number }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { runId: string; code: number }) =>
        callback(data);
      ipcRenderer.on("agent:exit", handler);
      return () => ipcRenderer.removeListener("agent:exit", handler);
    },
    onDelegationProgress: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:delegation-progress", handler);
      return () => ipcRenderer.removeListener("agent:delegation-progress", handler);
    },
    onDelegationInit: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:delegation-init", handler);
      return () => ipcRenderer.removeListener("agent:delegation-init", handler);
    },
    onSubagentStream: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:subagent-stream", handler);
      return () => ipcRenderer.removeListener("agent:subagent-stream", handler);
    },
    onDelegationCount: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:delegation-count", handler);
      return () => ipcRenderer.removeListener("agent:delegation-count", handler);
    },
    onShellCount: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:shell-count", handler);
      return () => ipcRenderer.removeListener("agent:shell-count", handler);
    },
    onShellOutput: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("agent:shell-output", handler);
      return () => ipcRenderer.removeListener("agent:shell-output", handler);
    },
    onChatSession: (callback: (data: { chatId: string; sessionId: string; tabId?: string; projectPath?: string; source?: "mobile" }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { chatId: string; sessionId: string }) =>
        callback(data);
      ipcRenderer.on("agent:chat-session", handler);
      return () => ipcRenderer.removeListener("agent:chat-session", handler);
    },
    onSandboxPreparation: (callback: (data: { sessionId: string; tabId?: string; preparationId: string; state: "preparing" | "ready" | "failed" | "stopping" | "stopped"; error?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; tabId?: string; preparationId: string; state: "preparing" | "ready" | "failed" | "stopping" | "stopped"; error?: string }) => callback(data);
      ipcRenderer.on("agent:sandbox-preparation", handler);
      return () => ipcRenderer.removeListener("agent:sandbox-preparation", handler);
    },
    onContextUsage: (callback: (data: { chatId: string; percentage: number | null; totalTokens: number; maxTokens: number }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { chatId: string; percentage: number; totalTokens: number; maxTokens: number }) => callback(data);
      ipcRenderer.on("agent:context-usage", handler);
      return () => ipcRenderer.removeListener("agent:context-usage", handler);
    },
    onTaskStatus: (callback: (data: { taskId: string; status: string; projectPath: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { taskId: string; status: string; projectPath: string }) => callback(data);
      ipcRenderer.on("agent:task-status", handler);
      return () => ipcRenderer.removeListener("agent:task-status", handler);
    },
    onCommandsChanged: (callback: (data: { commands: Array<{ name: string; description: string; argumentHint: string; aliases?: string[] }> }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { commands: Array<{ name: string; description: string; argumentHint: string; aliases?: string[] }> }) => callback(data);
      ipcRenderer.on("agent:commands-changed", handler);
      return () => ipcRenderer.removeListener("agent:commands-changed", handler);
    },
    onRenameProgress: (callback: (data: { phase: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { phase: string }) => callback(data);
      ipcRenderer.on("agent:rename-progress", handler);
      return () => ipcRenderer.removeListener("agent:rename-progress", handler);
    },
    onSessionNaming: (callback: (data: { sessionId: string; active: boolean }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; active: boolean }) => callback(data);
      ipcRenderer.on("agent:session-naming", handler);
      return () => ipcRenderer.removeListener("agent:session-naming", handler);
    },
    onSessionRenamed: (callback: (data: { sessionId: string; title: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; title: string }) => callback(data);
      ipcRenderer.on("agent:session-renamed", handler);
      return () => ipcRenderer.removeListener("agent:session-renamed", handler);
    },
    onModelChanged: (callback: (data: { sessionId: string; model: string; provider?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; model: string; provider?: string }) => callback(data);
      ipcRenderer.on("agent:model-changed", handler);
      return () => ipcRenderer.removeListener("agent:model-changed", handler);
    },
    onRemoteSettingsChanged: (callback: (data: { sessionId: string; revision?: number; thinkingLevel?: string; model?: string; provider?: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: Parameters<typeof callback>[0]) => callback(data);
      ipcRenderer.on("agent:remote-settings-changed", handler);
      return () => ipcRenderer.removeListener("agent:remote-settings-changed", handler);
    },
    // 模型切换/思考等级被模型能力 clamp 后，主进程回传实际生效等级（界面按真实值显示）
    onThinkingLevelChanged: (callback: (data: { sessionId: string; level: string; available?: string[] }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; level: string; available?: string[] }) => callback(data);
      ipcRenderer.on("agent:thinking-level-changed", handler);
      return () => ipcRenderer.removeListener("agent:thinking-level-changed", handler);
    },
    onPermissionModeChanged: (callback: (data: { sessionId: string; mode: "readonly" | "standard" | "auto-review" | "full" }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { sessionId: string; mode: "readonly" | "standard" | "auto-review" | "full" }) => callback(data);
      ipcRenderer.on("agent:permission-mode-changed", handler);
      return () => ipcRenderer.removeListener("agent:permission-mode-changed", handler);
    },
  },
  // ── 设备互联（mDNS 发现 + WS 配对连接） ──
  device: {
    getSelf: () => ipcRenderer.invoke("device:getSelf") as Promise<{ id: string; name: string; discoverable: boolean }>,
    listPaired: () => ipcRenderer.invoke("device:listPaired") as Promise<Array<{ id: string; name: string; key: string; pairedAt: number; lastSeen: number; online: boolean }>>,
    listDiscovered: () => ipcRenderer.invoke("device:listDiscovered") as Promise<Array<{ id: string; name: string; address: string; port: number }>>,
    setName: (name: string) => ipcRenderer.invoke("device:setName", { name }),
    startPair: () => ipcRenderer.invoke("device:startPair"),
    stopPair: () => ipcRenderer.invoke("device:stopPair"),
    manualScan: () => ipcRenderer.invoke("device:manualScan"),
    requestPair: (peer: { id: string; name: string; address: string; port: number }) => ipcRenderer.invoke("device:requestPair", { peer }) as Promise<{ ok: boolean; error?: string }>,
    acceptPair: (peer: { id: string; name: string; address: string; port: number }) => ipcRenderer.invoke("device:acceptPair", { peer }) as Promise<{ ok: boolean; error?: string }>,
    unpair: (id: string) => ipcRenderer.invoke("device:unpair", { id }),
    connect: (id: string) => ipcRenderer.invoke("device:connect", { id }) as Promise<{ ok: boolean; error?: string }>,
    sendMessage: (id: string, message: Record<string, unknown>) => ipcRenderer.invoke("device:sendMessage", { id, message }) as Promise<{ ok: boolean }>,
    // 事件订阅
    onPairRequest: (cb: (req: { id: string; name: string; address: string; port: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { id: string; name: string; address: string; port: number }) => cb(d);
      ipcRenderer.on("device:pair-request", h);
      return () => ipcRenderer.removeListener("device:pair-request", h);
    },
    onChanged: (cb: () => void) => {
      const h = () => cb();
      ipcRenderer.on("device:changed", h);
      return () => ipcRenderer.removeListener("device:changed", h);
    },
    onOnline: (cb: (d: { id: string }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { id: string }) => cb(d);
      ipcRenderer.on("device:online", h);
      return () => ipcRenderer.removeListener("device:online", h);
    },
    onOffline: (cb: (d: { id: string }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { id: string }) => cb(d);
      ipcRenderer.on("device:offline", h);
      return () => ipcRenderer.removeListener("device:offline", h);
    },
  },
  mobileTerminal: {
    getStatus: () => ipcRenderer.invoke("mobile-terminal:get-status"),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke("mobile-terminal:set-enabled", { enabled }),
    setPort: (port: number) => ipcRenderer.invoke("mobile-terminal:set-port", { port }),
    createOffer: (host?: string) => ipcRenderer.invoke("mobile-terminal:create-offer", { host }),
    listDevices: () => ipcRenderer.invoke("mobile-terminal:list-devices"),
    listPending: () => ipcRenderer.invoke("mobile-terminal:list-pending"),
    acceptPair: (requestId: string) => ipcRenderer.invoke("mobile-terminal:accept-pair", { requestId }) as Promise<{ ok: boolean }>,
    rejectPair: (requestId: string) => ipcRenderer.invoke("mobile-terminal:reject-pair", { requestId }) as Promise<{ ok: boolean }>,
    revoke: (deviceId: string) => ipcRenderer.invoke("mobile-terminal:revoke", { deviceId }) as Promise<{ ok: boolean }>,
    revokeMlinChat: (deviceId: string, pairedAt: number) =>
      ipcRenderer.invoke("mobile-terminal:revoke-mlin-chat", { deviceId, pairedAt }) as Promise<{ ok: boolean }>,
    rename: (deviceId: string, name: string) =>
      ipcRenderer.invoke("mobile-terminal:rename-device", { deviceId, name }) as Promise<{ ok: boolean }>,
    onPairRequest: (callback: (data: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: unknown) => callback(data);
      ipcRenderer.on("mobile-terminal:pair-request", handler);
      return () => ipcRenderer.removeListener("mobile-terminal:pair-request", handler);
    },
    onChanged: (callback: () => void) => {
      const handler = () => callback();
      ipcRenderer.on("mobile-terminal:devices-changed", handler);
      ipcRenderer.on("mobile-terminal:pair-requests-changed", handler);
      ipcRenderer.on("mobile-terminal:status-changed", handler);
      return () => {
        ipcRenderer.removeListener("mobile-terminal:devices-changed", handler);
        ipcRenderer.removeListener("mobile-terminal:pair-requests-changed", handler);
        ipcRenderer.removeListener("mobile-terminal:status-changed", handler);
      };
    },
    onError: (callback: (data: { message: string }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: { message: string }) => callback(data);
      ipcRenderer.on("mobile-terminal:error", handler);
      return () => ipcRenderer.removeListener("mobile-terminal:error", handler);
    },
  },
  // ── 手机浏览器访问（静态 HTTP 服务）──
  mobileWeb: {
    getStatus: () => ipcRenderer.invoke("mobile-web:get-status") as Promise<MobileWebStatusShape>,
    createPairLink: () => ipcRenderer.invoke("mobile-web:create-pair-link") as Promise<{ code: string; expiresAt: number }>,
    setEnabled: (enabled: boolean) => ipcRenderer.invoke("mobile-web:set-enabled", { enabled }) as Promise<MobileWebStatusShape>,
    setPort: (port: number) => ipcRenderer.invoke("mobile-web:set-port", { port }) as Promise<MobileWebStatusShape>,
    onStatusChanged: (callback: (status: MobileWebStatusShape) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: MobileWebStatusShape) => callback(data);
      ipcRenderer.on("mobile-web:status-changed", handler);
      return () => ipcRenderer.removeListener("mobile-web:status-changed", handler);
    },
  },
  // ── Mlin 个人桌面助理 ──
  mlin: {
    generateBot: (request: import("../shared/mlin-bot").BotRequest) => ipcRenderer.invoke("mlin:generate-bot", request) as Promise<import("../shared/mlin-bot").BotDesign>,
    cancelBot: (id: string) => ipcRenderer.invoke("mlin:cancel-bot", id) as Promise<void>,
    pendingApprovalCount: () => ipcRenderer.invoke("mlin:managed-runs:pending-count") as Promise<number>,
    coordination: {
      summary: () => ipcRenderer.invoke("mlin:coordination:summary") as Promise<import("../shared/mlin-coordination").MlinCoordinationSummary>,
      snapshot: () => ipcRenderer.invoke("mlin:coordination:snapshot") as Promise<import("../shared/mlin-coordination").MlinCoordinationSnapshot>,
      projectsForGrant: () => ipcRenderer.invoke("mlin:coordination:projects-for-grant") as Promise<import("../shared/mlin-coordination").MlinGrantableProject[]>,
      createGrant: (input: import("../shared/mlin-coordination").MlinCreateGrantInput) =>
        ipcRenderer.invoke("mlin:coordination:grant-create", input) as Promise<import("../shared/mlin-coordination").MlinReadGrant>,
      revokeGrant: (input: import("../shared/mlin-coordination").MlinRevokeGrantInput) =>
        ipcRenderer.invoke("mlin:coordination:grant-revoke", input) as Promise<import("../shared/mlin-coordination").MlinReadGrant>,
      decide: (input: import("../shared/mlin-coordination").MlinApprovalDecideInput) =>
        ipcRenderer.invoke("mlin:coordination:decide", input) as Promise<import("../shared/mlin-coordination").MlinApprovalRequest>,
      revokeAll: () => ipcRenderer.invoke("mlin:coordination:revoke-all") as Promise<import("../shared/mlin-coordination").MlinRevocationRecord>,
    },
    automation: {
      devices: () => ipcRenderer.invoke("mlin:capabilities:devices"),
      deviceGrants: () => ipcRenderer.invoke("mlin:capabilities:device-grants"),
      grantDevice: (device, project, paths, revision, minutes) => ipcRenderer.invoke("mlin:capabilities:device-grant", device, project, paths, revision, minutes),
      revokeDevice: (device, project) => ipcRenderer.invoke("mlin:capabilities:device-revoke", device, project),
      login: enabled => ipcRenderer.invoke("mlin:capabilities:login", enabled),
      rules: () => ipcRenderer.invoke("mlin:capabilities:rules"),
      saveRule: (id, project, paths, revision) => ipcRenderer.invoke("mlin:capabilities:rule-save", id, project, paths, revision),
      removeRule: id => ipcRenderer.invoke("mlin:capabilities:rule-remove", id),
    } satisfies import("../shared/mlin-project-capabilities").MlinAutomationApi,
    capabilityProjects: () => ipcRenderer.invoke("mlin:capabilities:projects") as Promise<import("../shared/mlin-project-capabilities").MlinCapabilityProject[]>,
    capabilityGrants: () => ipcRenderer.invoke("mlin:capabilities:grants") as Promise<import("../shared/mlin-project-capabilities").MlinProjectGrant[]>,
    grantProjectFiles: (projectId:string,paths:string[],ttlMinutes:number) => ipcRenderer.invoke("mlin:capabilities:grant", projectId, paths, ttlMinutes) as Promise<void>,
    revokeProjectFiles: (projectId:string) => ipcRenderer.invoke("mlin:capabilities:revoke", projectId) as Promise<void>,
    capabilityJobs: () => ipcRenderer.invoke("mlin:capabilities:jobs") as Promise<import("../shared/mlin-project-capabilities").MlinCapabilityJob[]>,
    readProjectFiles: (projectId:string,paths:string[],grantRevision:number,requestId:string) => ipcRenderer.invoke("mlin:capabilities:read", projectId, paths, grantRevision, requestId) as Promise<void>,
    capabilityWebhookStatus: () => ipcRenderer.invoke("mlin:capabilities:webhook-status") as Promise<import("../shared/mlin-project-capabilities").MlinWebhookStatus>,
    startCapabilityWebhook: () => ipcRenderer.invoke("mlin:capabilities:webhook-start") as Promise<import("../shared/mlin-project-capabilities").MlinWebhookReceipt>,
    stopCapabilityWebhook: () => ipcRenderer.invoke("mlin:capabilities:webhook-stop") as Promise<import("../shared/mlin-project-capabilities").MlinWebhookStatus>,
    listManagedRuns: () => ipcRenderer.invoke("mlin:managed-runs:list") as Promise<import("../shared/mlin-managed-runtime").MlinManagedRun[]>,
    decideManagedRun: (id:string, revision:number, decision:import("../shared/mlin-managed-runtime").MlinManagedDecision) =>
      ipcRenderer.invoke("mlin:managed-runs:decide", id, revision, decision) as Promise<void>,
    onShowPrivateActivity: (callback:()=>void) => {
      const handle = () => callback(); ipcRenderer.on("mlin:show-private-activity", handle);
      return () => ipcRenderer.removeListener("mlin:show-private-activity", handle);
    },
    listLocalRuns: () => ipcRenderer.invoke("mlin:local-runs:list") as Promise<import("../shared/mlin-runtime").MlinLocalRun[]>,
    enqueueLocalRun: (id: string) => ipcRenderer.invoke("mlin:local-runs:enqueue", id) as Promise<void>,
    getStatus: () => ipcRenderer.invoke("mlin:get-status") as Promise<MlinStatus>,
    updateConfig: (patch: MlinConfigPatch) => ipcRenderer.invoke("mlin:update-config", patch) as Promise<MlinStatus>,
    setPrimarySession: (sessionId: string | null) => ipcRenderer.invoke("mlin:set-primary-session", { sessionId }) as Promise<MlinStatus>,
    resetPrimarySession: () => ipcRenderer.invoke("mlin:reset-primary-session") as Promise<MlinStatus>,
    addSchedule: (input: MlinScheduleInput) => ipcRenderer.invoke("mlin:add-schedule", input) as Promise<MlinStatus>,
    updateSchedule: (id: string, patch: Partial<MlinScheduleInput>) => ipcRenderer.invoke("mlin:update-schedule", { id, patch }) as Promise<MlinStatus>,
    removeSchedule: (id: string) => ipcRenderer.invoke("mlin:remove-schedule", { id }) as Promise<MlinStatus>,
    runSchedule: (id: string) => ipcRenderer.invoke("mlin:run-schedule", { id }) as Promise<MlinStatus>,
    openWorkspace: () => ipcRenderer.invoke("mlin:open-workspace") as Promise<void>,
    onStatusChanged: (callback: (status: MlinStatus) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: MlinStatus) => callback(data);
      ipcRenderer.on("mlin:status-changed", handler);
      return () => ipcRenderer.removeListener("mlin:status-changed", handler);
    },
  },
  // ── 微信 ClawBot 通道（iLink） ──
  wechat: {
    getStatus: () => ipcRenderer.invoke("wechat:get-status") as Promise<WechatStatusShape>,
    setEnabled: (enabled: boolean) => ipcRenderer.invoke("wechat:set-enabled", { enabled }) as Promise<WechatStatusShape>,
    setProject: (projectId: string | null) => ipcRenderer.invoke("wechat:set-project", { projectId }) as Promise<WechatStatusShape>,
    startLogin: () => ipcRenderer.invoke("wechat:start-login") as Promise<WechatStatusShape>,
    cancelLogin: () => ipcRenderer.invoke("wechat:cancel-login") as Promise<WechatStatusShape>,
    submitVerifyCode: (code: string) => ipcRenderer.invoke("wechat:submit-verify-code", { code }) as Promise<WechatStatusShape>,
    logout: (accountId?: string) => ipcRenderer.invoke("wechat:logout", { accountId }) as Promise<WechatStatusShape>,
    onStatusChanged: (callback: (status: WechatStatusShape) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, data: WechatStatusShape) => callback(data);
      ipcRenderer.on("wechat:status-changed", handler);
      return () => ipcRenderer.removeListener("wechat:status-changed", handler);
    },
  },
  // ── 项目/会话迁移（发送端打包传输 + 接收端恢复） ──
  migration: {
    accept: (transferId: string, targetPath: string) => ipcRenderer.invoke("migration:accept", { transferId, targetPath }) as Promise<{ ok: boolean; error?: string }>,
    reject: (transferId: string) => ipcRenderer.invoke("migration:reject", { transferId }) as Promise<{ ok: boolean }>,
    start: (projectPath: string, deviceId: string, selection?: { files: string[]; sessions: string[] }) =>
      ipcRenderer.invoke("migration:start", { projectPath, deviceId, selection }) as Promise<{ ok: boolean; transferId?: string; error?: string }>,
    scan: (projectPath: string) => ipcRenderer.invoke("migration:scan", { projectPath }) as Promise<{
      files: Array<{ relPath: string; absPath: string; size: number; excluded: boolean }>;
      sessions: Array<{ file: string; name: string; mtime: number }>;
      totalSize: number;
      excludedCount: number;
    }>,
    getIgnore: () => ipcRenderer.invoke("migration:getIgnore") as Promise<string>,
    saveIgnore: (content: string) => ipcRenderer.invoke("migration:saveIgnore", { content }) as Promise<{ ok: boolean }>,
    resetIgnore: () => ipcRenderer.invoke("migration:resetIgnore") as Promise<string>,
    // 接收端事件(弹窗确认/完成)
    onIncoming: (cb: (d: { transferId: string; fromName: string; projectName: string; fileCount: number; totalSize: number; sessionCount: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; fromName: string; projectName: string; fileCount: number; totalSize: number; sessionCount: number }) => cb(d);
      ipcRenderer.on("migration:incoming", h);
      return () => ipcRenderer.removeListener("migration:incoming", h);
    },
    onCompleted: (cb: (d: { projectName: string; projectPath: string; originPath: string; fromName: string; sessionRestoredCount: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { projectName: string; projectPath: string; originPath: string; fromName: string; sessionRestoredCount: number }) => cb(d);
      ipcRenderer.on("migration:completed", h);
      return () => ipcRenderer.removeListener("migration:completed", h);
    },
    // 发送端回执(接收端恢复完成/失败)
    onReceipt: (cb: (d: { ok: boolean; projectName?: string; projectPath?: string; failures?: string[] }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { ok: boolean; projectName?: string; projectPath?: string; failures?: string[] }) => cb(d);
      ipcRenderer.on("migration:receipt", h);
      return () => ipcRenderer.removeListener("migration:receipt", h);
    },
    // 接收端传输进度(每块到达更新)
    onProgress: (cb: (d: { transferId: string; received: number }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; received: number }) => cb(d);
      ipcRenderer.on("migration:progress", h);
      return () => ipcRenderer.removeListener("migration:progress", h);
    },
    // 发送端传输进度(本地发送统计;phase: scanning 扫描 / packing 打包 / waiting 等待确认 / transferring 传输中 / sent 已发送 / rejected 被拒 / timeout 超时)
    onSendProgress: (cb: (d: { transferId: string; sent: number; total: number; phase?: "scanning" | "packing" | "waiting" | "transferring" | "sent" | "rejected" | "timeout" }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; sent: number; total: number; phase?: "scanning" | "packing" | "waiting" | "transferring" | "sent" | "rejected" | "timeout" }) => cb(d);
      ipcRenderer.on("migration:send-progress", h);
      return () => ipcRenderer.removeListener("migration:send-progress", h);
    },
    // 接收端阶段(verify 校验 / extract 解压 / session 会话恢复 / done 完成)
    onStage: (cb: (d: { transferId: string; stage: "verify" | "extract" | "session" | "done" }) => void) => {
      const h = (_e: Electron.IpcRendererEvent, d: { transferId: string; stage: "verify" | "extract" | "session" | "done" }) => cb(d);
      ipcRenderer.on("migration:stage", h);
      return () => ipcRenderer.removeListener("migration:stage", h);
    },
  },
  // Windows 防火墙放行提示(设备互联,一次)
  onFirewallHint: (cb: (d: { port: number }) => void) => {
    const h = (_e: Electron.IpcRendererEvent, d: { port: number }) => cb(d);
    ipcRenderer.on("device:firewall-hint", h);
    return () => ipcRenderer.removeListener("device:firewall-hint", h);
  },
});
