import { bootDiagnostics, closeDiagnostics, record, saveDiagnostics } from "./services/diagnostics";
import os from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { powerMonitor } from "electron";
import { translateAppText } from "../shared/i18n/app-messages";
import { projectWindowRoute } from "../shared/project-window";
import { applyUiLanguage, mainUiI18n, t } from "./services/ui-language";
import fs from "fs";
import { app, BrowserWindow, shell, ipcMain, Menu, nativeTheme, dialog, protocol, screen, autoUpdater as electronAutoUpdater } from "electron";
import path from "path";
import { pathToFileURL } from "node:url";
import { loadUserEnv } from "./utils/user-path";
import { installSystemProxyFetch, redactProxyUrl } from "./services/system-proxy";
import { getResourcesDir, emHome } from "./utils/paths";
import { prototypeBaseUrl } from "./utils/prototype-html";
import { closeAssetPreviews } from "./services/asset-preview-service";
import { CHAT_PREVIEW_SCHEME, ownsChatHtmlPreview, releaseChatHtmlPreview, serveChatHtmlPreview } from "./services/chat-html-preview";
import { EditorFileAccess } from "./services/editor-file-access";
import { registerUpdateWindow, startAutoUpdater } from "./services/auto-updater";
import { startUiPatches, type UiPatchRuntime } from "./services/ui-patch-runtime";
import { initialWindowBounds, readWindowState, syncWindowLimits, trackWindowState } from "./services/window-state";

// 统一配置目录：所有 Pi SDK 和 EM 数据都在 ~/.momentum/ 下
// agentDir 用 ~/.momentum/agent（严格对应 Pi 默认的 ~/.pi/agent 层级，不再有 pi/pi-agent 子目录）
const EM_HOME = emHome();
protocol.registerSchemesAsPrivileged([{ scheme: CHAT_PREVIEW_SCHEME, privileges: { standard: true, secure: true } }]);
// The launcher must restore hidden windows instead of starting another background instance.
// Set the data path first so dev:isolated retains its independent instance lock.
app.setPath("userData", path.join(EM_HOME, "electron"));
if(!app.requestSingleInstanceLock())app.exit(0);
process.env.PI_CODING_AGENT_DIR = path.join(EM_HOME, "agent");
// Pi SDK 品牌定制：项目级配置目录 .pi → .momentum（官方定制点 piConfig.configDir）。
// 改由 scripts/patch-pi-config.cjs 在 postinstall 阶段写入，打包产物自带该值。
// 这里只读不写：app 包已做 ad-hoc 签名（mac.identity: "-"），运行时改包内任何文件
// 都会失效 _CodeSignature/CodeResources，下次启动被 Gatekeeper 判为"已损坏"。
// 因此只在值不符时告警，由 build 流程保证正确，不在用户机器上补救。
try {
  const sdkRoot = path.join(app.getAppPath(), "node_modules", "@earendil-works", "pi-coding-agent", "package.json");
  // node_modules 可能在 asar 内，也可能被 asarUnpack 到 *.asar.unpacked（native 模块必须解包）。
  // 两个前缀都试一遍，别假设某一种形态——否则打包形态一变，这段校验就静默失效了。
  const sdkPkgPath = [sdkRoot, sdkRoot.replace(".asar", ".asar.unpacked")]
    .find((candidate) => fs.existsSync(candidate));
  if (sdkPkgPath) {
    const sdkPkg = JSON.parse(fs.readFileSync(sdkPkgPath, "utf-8")) as { piConfig?: { configDir?: string } };
    if (sdkPkg.piConfig?.configDir !== ".momentum") {
      console.warn(
        "[pi] SDK 项目级配置目录未定制为 .momentum，后续建项目会落在 .pi/；重新执行 npm install 以应用 scripts/patch-pi-config.cjs：",
        sdkPkgPath,
      );
    }
  }
} catch (e) { console.warn("[pi] SDK package.json 检测跳过（只读环境）:", (e as Error).message); }

// Redirect Electron userData to our directory so all data lives in one place

// 禁用磁盘缓存:win 上 userData/GPUCache 目录常因残留/杀软占用创建失败
// ("Unable to move the cache: 拒绝访问 0x5")——失败自动降级内存缓存,功能无影响,但刷屏
// 报错。禁用后缓存走内存,消除日志噪音(需在 ready 前设置)
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache"); // GPU shader 缓存
// 根据物理内存与用户设置计算启动期性能档位，注入 Chromium / V8 内存约束。
const bootPerformanceProfile = resolvePerformanceProfile(readPerformanceModeFast(EM_HOME), os.totalmem());
if (bootPerformanceProfile.tier === "lite") {
  // 低内存档限制 HTTP/媒体缓存上限，避免把全部缓存堆进内存或磁盘无界膨胀
  app.commandLine.appendSwitch("disk-cache-size", "16777216");
  app.commandLine.appendSwitch("media-cache-size", "16777216");
} else {
  app.commandLine.appendSwitch("disk-cache-size", "0"); // HTTP 磁盘缓存(net/disk_cache 报错源)
}
if (bootPerformanceProfile.v8MaxOldSpaceMiB !== null) {
  const jsFlags = bootPerformanceProfile.tier === "lite"
    ? `--max-old-space-size=${bootPerformanceProfile.v8MaxOldSpaceMiB} --optimize-for-size`
    : `--max-old-space-size=${bootPerformanceProfile.v8MaxOldSpaceMiB}`;
  app.commandLine.appendSwitch("js-flags", jsFlags);
}
if (bootPerformanceProfile.rendererProcessLimit !== null) {
  app.commandLine.appendSwitch("renderer-process-limit", String(bootPerformanceProfile.rendererProcessLimit));
}
if (bootPerformanceProfile.rasterThreads !== null) {
  app.commandLine.appendSwitch("num-raster-threads", String(bootPerformanceProfile.rasterThreads));
}

import { listSessions as listMlinTargetSessions } from "./services/session-service";
import { registerVoiceInput } from "./services/voice-input-ipc";
import { registerDesktopNotify } from "./services/desktop-notify";
import { registerWebAccessSettings } from "./services/web-access-ipc";
import { composerDrafts } from "./services/composer-drafts";
import { registerIpcHandlers } from "./ipc-handlers";
import { ProjectService } from "./services/project-service";
import { FileService } from "./services/file-service";
import { AgentService } from "./services/agent-service";
import { readPerformanceModeFast, Store } from "./services/store";
import { resolvePerformanceProfile } from "../shared/performance-profile";
import { getNativeConfig } from "./services/native-config";
import { armSessionDirReady, primeSessionManagerClass } from "./services/pi-session-dir";

import { cleanupOrphanCaches, cleanupTempCaches, readCache } from "./services/session-cache";
import {
  findEmptyWorkspaceWindow,
  focusProjectWindow,
  focusWindow,
  isWorkspaceWindow,
  watchProjectWindow,
} from "./services/window-manager";
import { normalizePermissionMode } from "./services/permission/execution-context";
import { parseLaunchDirectory, resolveExistingDirectory } from "./services/launch-target";
import { setDesktopSessions, removeDesktopSessions } from "./services/session-visibility";
import { SessionCoordinator } from "./services/session-coordinator";
import { RemoteCommandRouter } from "./services/remote-command-router";
import { RemoteTerminalService } from "./services/remote-terminal-service";
import { mobileWebController, stopMobileWebService } from "./services/mobile-web-service";
import { MlinManagedRuntime } from "./services/mlin-managed-runtime";
import { registerMlinCapabilities } from "./services/mlin-capabilities-ipc";
import { MlinMobileAssistant, type RemoteText } from "./services/mlin-coordination/mobile";
import { registerMlinCoordination } from "./services/mlin-coordination";
import { RemoteMlinChat } from "./services/remote-mlin-chat";
import { isPrivateMlinHost, registerMlinLocalRuntime, trustMlinHost } from "./services/mlin-runtime-ipc";
import { mlinController, registerMlinIpc } from "./services/mlin-controller";
import { autoReviewService } from "./services/permission/auto-review";
import { createReviewExecutor } from "./services/permission/auto-review-model";
import { extractReviewContext } from "./services/permission/auto-review-context";
import { registerWechatIpc, wechatController } from "./services/wechat-controller";
import { readPolicy, syncBridge } from "./services/bridge-channel";
import { broadcast } from "./services/ipc-broadcast";
import { appEventBus } from "./services/app-event-bus";
import { applyDockIcon } from "./utils/dock-icon";
import { shutdownWindowsExecutionWorkers } from "./services/sandbox/windows-execution-manager";
import { cancelAllWindowsDrafts } from "./services/sandbox/windows-draft-prewarm";
import { releaseSandbox } from "./services/sandbox/manager";
import { backgroundShellRegistry } from "./services/background-shell/registry";
import { DesktopTray } from "./services/desktop-tray";
import { closeAllMcpClients } from "./services/mcp-runtime";
import { snapshotProcessPids, stopAllProcesses } from "./services/process-service";
import { signalTrackedChildren, snapshotTrackedChildren } from "./services/process-registry";

const isDev = !app.isPackaged;
let uiPatches: UiPatchRuntime | undefined;
let patchBusy = () => true;
let desktopTray:DesktopTray|undefined;
/** 就绪前经 macOS open-file 或 second-instance 到达的待打开目录队列 */
const pendingOpenDirs: string[] = [];
let appReadyForOpenDir = false;

function enqueueOrOpenDirectory(dirPath: string): void {
  if (appReadyForOpenDir) {
    void openDirectoryInApp(dirPath).catch((error) => {
      console.error("[cli] 打开目标目录失败:", error);
    });
    return;
  }
  if (!pendingOpenDirs.includes(dirPath)) {
    pendingOpenDirs.push(dirPath);
  }
}

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  const dirPath = resolveExistingDirectory(filePath);
  if (!dirPath) {
    console.warn("[cli] 忽略非目录 open-file 请求:", filePath);
    return;
  }
  enqueueOrOpenDirectory(dirPath);
});

app.on("second-instance", (_event, argv, workingDirectory) => {
  const parsed = parseLaunchDirectory(argv, {
    isPackaged: app.isPackaged,
    cwd: workingDirectory,
  });
  if (parsed.dirPath) {
    enqueueOrOpenDirectory(parsed.dirPath);
    return;
  }
  if (parsed.invalidArg) {
    console.warn("[cli] 忽略无效的二次唤起目录参数:", parsed.invalidArg);
  }
  void desktopTray?.showWindows().catch(error=>console.error("[tray] Restore failed:",error));
});
electronAutoUpdater.on("before-quit-for-update",()=>desktopTray?.beginQuit());
app.on("will-quit",()=>desktopTray?.dispose());

function builtRendererEntry(): string {
  return pathToFileURL(path.join(__dirname, "..", "..", "renderer", "dist", "index.html")).href;
}

function rendererEntry(): string {
  return isDev ? "http://localhost:5173" : builtRendererEntry();
}

function loadApp(window: BrowserWindow, hash = "", opts: { openDevTools?: boolean } = {}): void {
  const baseUrl = rendererEntry();

  // 将 hash 直接拼入 URL，确保 React 初始化时就拿到完整路由
  const hashPart = hash ? `#${hash}` : "";
  window.loadURL(baseUrl + hashPart);
  if (isDev && opts.openDevTools !== false) window.webContents.openDevTools({ mode: "detach" });
}

/**
 * 启动期重活一律在**首屏渲染之后**再跑。
 *
 * 这些活（Pi SDK 冷导入 ≈ 近千个模块、会话目录迁移）与首屏争同一块磁盘和 CPU，跑在前面
 * 会让首帧直接变慢——用户看到的就是「窗口出来了但空白/点不动」。窗口出现不等于页面已渲染，
 * 所以判据用 did-finish-load，并兜一个超时：页面加载失败也不能让会话与模型永远不初始化。
 */
function runAfterFirstPaint(window: BrowserWindow, task: () => void): void {
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    try { task(); } catch (e) { console.warn("[startup] 首屏后任务启动失败:", (e as Error).message); }
  };
  if (!window.webContents.isLoading()) { setImmediate(start); return; }
  window.webContents.once("did-finish-load", () => setImmediate(start));
  setTimeout(start, 8000);
}

// Tab 状态备份（macOS 合盖崩溃恢复），新建窗口时需清空防止跨窗口污染
let tabBackup: { tabs: Array<{ id: string; type: string; title: string; titleKey?: string; filePath?: string; sessionId?: string }>; activeTabId: string | null } | null = null;

let sharedServices: {
  store: Store;
  projectService: ProjectService;
  fileService: FileService;
  agentService: AgentService;
  remoteTerminalService: RemoteTerminalService;
} | null = null;

/**
 * 渲染进程健康诊断：渲染进程非正常退出后，窗口会变成「帧已销毁、窗口对象还在」的僵尸状态，
 * 之后每次广播都会抛「Render frame was disposed before WebFrameMain could be accessed」。
 * 只看那串刷屏判断不出真正原因（崩溃？被系统杀死？页面重载？）——这里把原因打出来。
 * 不自动恢复：崩溃应当被看见，自动重载会把它藏起来（且会与持续崩溃形成重启循环）。
 */
function watchRendererGone(window: BrowserWindow): void {
  window.on("unresponsive", () => record("renderer.hung", undefined, window.id));
  window.on("responsive", () => record("renderer.recovered", undefined, window.id));
  window.webContents.on("before-input-event", (event, key) => {
    if (key.type === "keyDown" && !key.isAutoRepeat && (key.control || key.meta) && key.shift && key.key.toLowerCase() === "f12") {
      event.preventDefault();
      void saveDiagnostics().catch(() => dialog.showErrorBox("Momentum", t("about.logFailed")));
    }
  });
  window.webContents.on("render-process-gone", (_event, details) => {
    record(details.reason === "oom" ? "renderer.oom" : "renderer.gone", undefined, details.exitCode);
    console.error(`[renderer] 渲染进程退出: reason=${details.reason} exitCode=${details.exitCode}`);
  });
}

export async function createWindow(hash?: string, isMain = false, background = false): Promise<BrowserWindow> {
  // 主窗口恢复上次的几何状态；其它窗口（Cmd+N / 打开项目到新窗口）不恢复——同一份记录被多窗口
  // 共用会互相覆盖，且新窗口叠在主窗口上不如默认尺寸顺手。
  const saved = isMain ? readWindowState() : null;
  const mlinWindow = hash === "/mlin" || hash === "/mlin?activity=1";
  const layout = mlinWindow ? "mlin" : "workspace";
  const display = saved ? screen.getDisplayMatching(saved) : screen.getPrimaryDisplay();
  const window = new BrowserWindow({
    show: !background,
    ...initialWindowBounds(layout, display.workArea, saved),
    ...(saved ? { x: saved.x, y: saved.y } : {}),
    titleBarStyle: "hiddenInset",
    // Windows：隐藏系统标题栏（保留窗口框架/Snap/缩放），窗口按钮由 renderer 自绘（WindowControls）
    ...(process.platform === "win32" ? { titleBarStyle: "hidden" as const } : {}),
    // 窗口图标：Windows / Linux 用（macOS 忽略此选项、图标由 bundle 决定，故 mac 不传）。
    // 按平台选格式（win 认 ico、linux 认 png）—— 曾统一传 icon.icns 且 dev 不传：前者在非 mac
    // 不受支持（形同无效），后者让 dev 下窗口/任务栏顶着 Electron 默认图标。
    ...(process.platform === "darwin" ? {} : {
      icon: path.join(__dirname, "..", "..", "..", "assets",
        process.platform === "win32" ? "icon.ico" : "icon.png"),
    }),
    webPreferences: {
      preload: path.join(__dirname, "..", "..", "preload", "dist", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      additionalArguments: [
        `--momentum-perf-tier=${bootPerformanceProfile.tier}`,
        `--momentum-perf-mode=${bootPerformanceProfile.mode}`,
        `--momentum-total-mem-mib=${bootPerformanceProfile.totalMemoryMiB}`,
      ],
    },
  });
  syncWindowLimits(window, layout);
  trustMlinHost(window.webContents, mlinWindow);
  watchProjectWindow(window);
  if (isMain) trackWindowState(window);

  // 有记录 ⇒ 恢复用户上次的状态（是否最大化照旧）；无记录 ⇒ 保持 macOS 既有的「启动即铺满可用屏幕」
  // 默认（非全屏，保留菜单栏/Dock）——避免固定 1400×900 在小屏上呈「满高不满宽」
  if (!background && saved) {
    if (saved.maximized) window.maximize();
  } else if (!background && process.platform === "darwin") {
    window.maximize();
  }

  // Windows 自绘按钮需要最大化状态：主进程监听并广播
  if (process.platform === "win32") {
    window.on("maximize", () => window.webContents.send("win:maximized-changed", true));
    window.on("unmaximize", () => window.webContents.send("win:maximized-changed", false));
  }

  // Initialize shared services and IPC handlers once for all workspace windows.
  if (!sharedServices) {
    const store = new Store();
    const projectService = new ProjectService(store);
    const fileService = new FileService();
    // Seed default Agent templates on first launch
    const { seedDefaults } = require("./services/agent-templates");
    const promptWarning = seedDefaults();
    if (promptWarning) console.warn("[prompts]", promptWarning);
    const agentService = new AgentService(store);
    const resumeMemory=()=>{void agentService.memory.resume().catch(error=>console.warn("[memory] 恢复后调度未完成：",(error as Error).message));};
    powerMonitor.on("resume",resumeMemory);
    app.once("will-quit",()=>powerMonitor.removeListener("resume",resumeMemory));
    const coordinator = new SessionCoordinator(projectService, agentService);
    const commandRouter = new RemoteCommandRouter(coordinator, agentService, store);
    const remoteTerminalService = new RemoteTerminalService(
      async (deviceId, command, isAuthorized, uploads, download) => {
        if (command.payload.command.startsWith("mlin.chat.")) {
          return mobileMlin.handle(deviceId, command);
        }
        if (command.payload.command.startsWith("mlin.documents.")) {
          return mlinRemote(deviceId, command);
        }
        return commandRouter.handle(deviceId, command, isAuthorized, uploads, download);
      },
      { port: store.getSettings().mobileAppPort ?? 47_778, relayFile: path.join(emHome(), "mobile-relay.json") },
    );
    let mobileAssistant: MlinMobileAssistant | undefined;
    const mobileMlin: RemoteMlinChat = new RemoteMlinChat({
      devices: remoteTerminalService,
      confirm: async (name, code) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 45_000);
        try {
          const result = await dialog.showMessageBox({
            type: "question", title: "Momentum · Mlin", message: "长期允许这部手机与 Mlin 对话？",
            detail: "设备  " + name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").slice(0, 64) +
              "\n请核对手机上的确认码  " + code +
              "\n\n手机使用独立的本次连接上下文，普通对话会发送给电脑默认模型，可能产生费用。不会继承桌面会话、文档或操作权限。会话统计须另行确认。" +
              "\n\n重连或重启后仍有效，直至撤销或解除配对。可在电脑「工具箱 → 连接手机」或手机 Mlin 页面撤销。",
            buttons: ["暂不允许", "允许此设备"], defaultId: 0, cancelId: 0,
            noLink: true, signal: controller.signal,
          });
          return result.response === 1 && !controller.signal.aborted;
        } catch { return false; }
        finally { clearTimeout(timer); }
      },
      run: async (text, allowed, peer) => {
        if (!mobileAssistant) throw Error("助理尚未就绪");
        return mobileAssistant.run(text, allowed, peer);
      },
    });
    appEventBus.subscribe((event) => remoteTerminalService.forwardAppEvent(event));
    sharedServices = {
      store,
      projectService,
      fileService,
      agentService,
      remoteTerminalService,
    };
    // 已配对手机应能在应用重启后直接重连；首次使用前不监听额外端口。
    // 端口是两条通道共享的：任一开关开着且已有配对设备时才监听，
    // 具体该不该听由 syncBridge 按两个开关合算（见 bridge-channel.ts）。
    if (remoteTerminalService.listDevices().length > 0) {
      void syncBridge(store, remoteTerminalService).catch((error: unknown) => {
        console.error("[mobile-terminal] 启动失败:", error instanceof Error ? error.message : String(error));
      });
    } else {
      remoteTerminalService.setAccessPolicy(readPolicy(store.getSettings()));
    }
    // Seed bundled skills (~/.momentum/skills/) — only if not already installed
    const { seedBundledSkills } = require("./services/skill-service");
    seedBundledSkills();
    // Seed default MCP configs (~/.momentum/mcp.json, EM 独立配置)
    const { seedDefaultMcp } = require("./services/mcp-service");
    seedDefaultMcp();
    // 冷启动预热(后台,首屏之后):预加载 Pi SDK/model runtime,让首条消息发送不现场初始化
    // (仅首次进程执行一次)。**必须晚于首屏**：它要 import 近千个模块，跑在前面会把首帧吃掉。
    // lite 低内存档跳过投机预热，改为首次发送消息时按需加载以压低常驻内存。
    if (bootPerformanceProfile.prewarmSdk) {
      const { prewarm } = require("./services/prewarm");
      runAfterFirstPaint(window, () => { prewarm(store).catch(() => {}); });
    }
    // NOTE: Orphan session cleanup — Pi SDK manages sessions via its own SessionManager
    // No automatic cleanup needed; old Claude SDK cache cleanup removed

    patchBusy = registerIpcHandlers(sharedServices);
    registerVoiceInput(store, window.webContents.session, rendererEntry());
    registerDesktopNotify(store, rendererEntry());
    registerWebAccessSettings(store, rendererEntry(), () => agentService.scheduleWebToolRebuild());
    // 手机浏览器访问：装配静态服务控制器并按磁盘开关启停（默认关闭）。
    // 放在 registerIpcHandlers 之后，确保 firewall-hint 等事件监听已就位再启动服务。
    mobileWebController.configure({
      store,
      remoteTerminalService,
      ensureBridge: () => syncBridge(store, remoteTerminalService),
      broadcast,
      isWindows: process.platform === "win32",
    });
    void mobileWebController.bootstrap();

    // Mlin 个人桌面助理：初始化专属工作区、主会话绑定与定时任务调度器。
    let modelConfig: Awaited<ReturnType<typeof getNativeConfig>> | undefined;
    let closingManaged = false;
    const managedRoute = () => {
      if (!modelConfig) return;
      const view = modelConfig.view(), provider = view.apiProviders.current, model = view.model;
      if (!provider || !model) return;
      return {label:provider + "/" + model,revision:modelConfig.modelConfigRevision()};
    };
    // 外部聊天不能触达桌面主会话的工具结果、历史和授权。
    const remoteText: RemoteText = async (text, valid, previous) => {
      const repo = modelConfig;
      const selected = managedRoute();
      if (!repo || !selected || !valid() || closingManaged) throw Error("助理不可用");
      const runtime = await repo.getRuntime();
      const model = repo.getDefaultModel();
      if (!model || selected.label !== model.provider + "/" + model.id || selected.revision !== managedRoute()?.revision ||
          !valid() || closingManaged) throw Error("模型或授权已变化");
      const message = previous ? JSON.stringify({ previous, question: text }) : text;
      const reply = await runtime.completeSimple(model, {
        systemPrompt: "你是 Mlin。只根据本次对话回答，没有工具、项目、文件或其他设备的历史记录。不要编造操作或运行状态。previous 是本次连接上一组问答。",
        messages: [{ role: "user", content: message, timestamp: Date.now() }],
      }, { signal: AbortSignal.timeout(90_000), maxTokens: 2000 });
      if (!valid() || closingManaged || reply.stopReason !== "stop" || reply.content.some(block => block.type === "toolCall"))
        throw Error("未获得完整回复");
      return reply.content.filter(block => block.type === "text").map(block => block.text).join("").trim();
    };
    const managed = new MlinManagedRuntime(path.join(emHome(),"mlin-managed-runtime.sqlite"),{
      isCurrent: action => !closingManaged && mlinController.isManagedCurrent(action),
      execute: async action => {
        const repo = modelConfig;
        if (!repo) throw Error("模型配置未就绪。");
        const runtime = await repo.getRuntime();
        const model = repo.getDefaultModel();
        const selected = managedRoute();
        if (!model || !selected || selected.label !== model.provider+"/"+model.id || closingManaged || !mlinController.isManagedCurrent(action)) throw Error("模型、接收方或审批内容已改变。");
        const signal = AbortSignal.timeout(90_000);
        const reply = await runtime.completeSimple(model,{
          systemPrompt:"只根据这条任务生成文本结果。没有工具、文件、其他对话或外部操作权限；不要声称已经执行任何外部操作。",
          messages:[{role:"user",content:action.prompt,timestamp:Date.now()}],
        },{signal,maxTokens:1000});
        if (reply.stopReason !== "stop" || reply.content.some(block=>block.type==="toolCall")) throw Error("未获得完整文本。");
        const text=reply.content.filter(block=>block.type==="text").map(block=>block.text).join("").trim();
        if (!text) throw Error("模型未返回文本。");
        return text;
      },
    });
    app.once("before-quit",()=>{closingManaged=true;managed.stop();});
    mlinController.configure({
      managed:{route:managedRoute,enqueue:a=>managed.enqueue(a),getOccurrence:id=>managed.getOccurrence(id)},
      executeScheduledPrompt: async (prompt, target) => {
        if (!target || !target.projectId) return remoteText(prompt, () => !closingManaged);
        const projectPath = target.projectId
          ? store.getProjects().find(project => project.id === target.projectId)?.path
          : mlinController.getWorkspacePath();
        if (!projectPath || !(await listMlinTargetSessions(projectPath)).some(session => session.sessionId === target.sessionId && !session.archivedAt)) {
          throw new Error("定时任务的目标会话已移除或归档");
        }
        return wechatController.runAssistantTurn(prompt, { projectPath, sessionId: target.sessionId });
      },
      notifyWechat: (text) => wechatController.notifyLatestPeer(text),
    });
    registerMlinIpc();
    registerMlinLocalRuntime(path.join(emHome(), "mlin-local-runtime.sqlite"), rendererEntry(), managed);
    const mlinRemote = registerMlinCapabilities(emHome(), () => store.getProjects(), remoteTerminalService);
    const mlinCoordination = registerMlinCoordination({
      entry: rendererEntry(),
      getProjects: () => projectService.list().filter(project => project.exists),
      getSessionRuntimeState: id => agentService.getBusyState(id),
    });
    mobileAssistant = new MlinMobileAssistant({
      store: mlinCoordination.store, projection: mlinCoordination.projection, text: remoteText,
      confirm: async (detail, signal) => {
        if (closingManaged || signal.aborted) return false;
        const result = await dialog.showMessageBox({ title: "Momentum · Mlin", message: "允许手机查看这次会话统计？",
          detail, type: "question", buttons: ["拒绝", "仅允许本次"], defaultId: 0, cancelId: 0, noLink: true, signal });
        return result.response === 1 && !signal.aborted && !closingManaged;
      },
    });
    agentService.configureMlinCoordination({
      store: mlinCoordination.store,
      projection: mlinCoordination.projection,
      configRevision: () => !closingManaged ? modelConfig?.modelConfigRevision() : undefined,
      confirm: async (detail, signal) => {
        if (signal.aborted || closingManaged || window.isDestroyed()) return false;
        const answer = await dialog.showMessageBox({
          type: "question", title: "Momentum · Mlin", message: "确认本次会话操作？", detail,
          buttons: ["取消", "仅允许本次"], defaultId: 0, cancelId: 0, noLink: true, signal,
        });
        return answer.response === 1 && !signal.aborted && !closingManaged && !window.isDestroyed();
      },
    });
    void getNativeConfig(store).then(repo=>{
      if(closingManaged) return;
      modelConfig=repo; managed.start(); mlinController.primeManaged();
    }).catch(error=>console.error("[mlin-managed] unavailable",error));

    // 自动审查使用默认模型单独判断敏感操作，批准后在宿主环境执行。
    // 上下文只给“用户当前目标 + 本轮已执行动作”：没有目标时审查器只能保守拒绝，会把正常操作误挡。
    autoReviewService.configure({
      executor: createReviewExecutor(store),
      resolveContext: (sessionId) => {
        try {
          const entries = agentService.findActiveChat(sessionId)?.session?.sessionManager.getBranch();
          return extractReviewContext(entries);
        } catch {
          // 会话未就绪或条目未加载：当作没有上下文，让审查器按保守策略判。
          return undefined;
        }
      },
      log: (message, detail) => console.error(`[auto-review] ${message}`, detail ?? ""),
    });

    // 微信 ClawBot 通道：固定绑定到 Mlin 助理专属工作区与持久主会话，
    // 不再向普通开发项目新建对话，实现微信 ↔ 桌面端 Mlin 连续同步对话。
    wechatController.configure({
      store,
      agentService,
      resolveProjectPath: () => mlinController.getWorkspacePath(),
      isolatedText: text => remoteText(text, () => !closingManaged),
      resolvePrimarySessionId: () => mlinController.getPrimarySessionId(),
      onPrimarySessionBound: (sessionId) => { mlinController.setPrimarySessionId(sessionId); },
      resolveAssistantName: () => mlinController.getStatus().config.name,
      resolveScheduleCount: () => mlinController.getStatus().config.schedules.filter((s) => s.enabled && !s.managed).length,
      resolvePermissionMode: () => normalizePermissionMode(store.getSettings().chatPermissionMode),
      resolveModel: () => {
        const primary = mlinController.getPrimarySessionId();
        return (primary ? readCache(primary)?.model : undefined) ?? store.getSettings().model;
      },
      mainWindow: window,
    });
    registerWechatIpc();
    void wechatController.bootstrap();

    startAutoUpdater(window, () => { void uiPatches?.check(); });

    // tab 状态主进程备份（macOS 合盖 GPU 恢复时渲染进程 localStorage 不可靠）
    ipcMain.handle("tab:save", (event, data) => {
      const sender = event.sender;
      const win = BrowserWindow.fromWebContents(sender);
      const standalone = /^#\/mlin(?:[/?]|$)/.test(new URL(sender.getURL()).hash);
      if (!standalone) tabBackup = data;
      const tabs = Array.isArray(data?.tabs) ? data.tabs : [];
      const open: string[] = [];
      let activeSessionId: string | null = null;
      for (const tab of tabs) {
        if (tab?.type !== "chat" || typeof tab.sessionId !== "string") continue;
        open.push(tab.sessionId);
        if (tab.id === data.activeTabId) activeSessionId = tab.sessionId;
      }
      const valid = () => !!win && !win.isDestroyed() && !sender.isDestroyed() && !sender.isCrashed()
        && (standalone ? /#\/mlin(?:[/?]|$)/.test(sender.getURL()) : isWorkspaceWindow(win));
      const release = (sid: string) => sharedServices?.agentService.reclaimChat(sid);
      const first = setDesktopSessions(sender.id, open, valid, release, activeSessionId);
      if (first) sender.once("destroyed", () => removeDesktopSessions(sender.id, release));
    });
    ipcMain.handle("tab:restore", () => tabBackup);

    // NOTE: Orphan SDK session cleanup removed — will be replaced
    // with a proper session detection/management UI in a future update.

    // Process pending rename cleanup tasks (from project:rename-exec)
    const cleanFile = path.join(emHome(), ".cleanup-pending.json");
    if (fs.existsSync(cleanFile)) {
      try {
        const tasks = JSON.parse(fs.readFileSync(cleanFile, "utf-8")) as Array<{
          oldDir: string; oldSessionDir: string; oldPiSessionDir?: string; timestamp: number;
        }>;
        for (const task of tasks) {
          try {
            if (task.oldDir && fs.existsSync(task.oldDir)) {
              fs.rmSync(task.oldDir, { recursive: true, force: true });
            }
            if (task.oldSessionDir && fs.existsSync(task.oldSessionDir)) {
              fs.rmSync(task.oldSessionDir, { recursive: true, force: true });
            }
            if (task.oldPiSessionDir && fs.existsSync(task.oldPiSessionDir)) {
              fs.rmSync(task.oldPiSessionDir, { recursive: true, force: true });
            }
          } catch { /* skip broken tasks */ }
        }
        fs.rmSync(cleanFile);
      } catch { /* corrupted file, delete it */ try { fs.rmSync(cleanFile); } catch { /* ignore */ } }
    }
  }

  desktopTray ??= new DesktopTray({
    noticeDismissed:()=>sharedServices!.store.getSettings().closeToTrayNoticeDismissed===true,
    rememberNotice:async()=>{
      const store=sharedServices!.store;
      await getNativeConfig(store);
      const settings=store.getSettings();settings.closeToTrayNoticeDismissed=true;store.saveSettings(settings);
    },
    createWindow:()=>createWindow(undefined,true),
    projectNames:()=>new Map(sharedServices!.store.getProjects().map(project=>[project.id,project.name])),
  });
  desktopTray.attach(window);
  registerUpdateWindow(window, [rendererEntry(), builtRendererEntry()]);
  uiPatches?.track(window.webContents);
  loadApp(window, hash);

  watchRendererGone(window);
  const contents = window.webContents;
  const owner = contents.id;
  contents.on("will-frame-navigate", event => {
    if (!event.isMainFrame && (event.initiator !== contents.mainFrame || !ownsChatHtmlPreview(owner, event.url))) {
      event.preventDefault();
    }
  });
  contents.on("render-process-gone", () => releaseChatHtmlPreview(owner));
  contents.once("destroyed", () => releaseChatHtmlPreview(owner));

  window.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  // 链接点击/导航拦截:站内(同 origin 或 file://)放行,外部 URL 用系统浏览器打开——
  // 否则 Mint 回复里的链接点击后窗口内跳走,EM 界面被替换无法返回(只能重启)
  window.webContents.on("will-navigate", (event, url) => {
    const current = window.webContents.getURL();
    const sameOrigin = (() => {
      try { return new URL(url).origin === new URL(current).origin; } catch { return false; }
    })();
    if (sameOrigin || url.startsWith("file://")) return; // 站内(hash 路由/同源)放行
    event.preventDefault();
    shell.openExternal(url);
  });

  return window;
}

app.whenReady().then(async () => {
  bootDiagnostics(EM_HOME);
  // Windows 的桌面通知需要进程带 Application User Model ID，且要与开始菜单快捷方式的 AUMID
  // 一致（electron-builder 的 appId 写的就是 com.momentum.app）。开发态没有安装快捷方式，
  // 用可执行文件路径兜底，否则系统 toast 不会显示。
  if (process.platform === "win32") app.setAppUserModelId(isDev ? process.execPath : "com.momentum.app");
  // Local diagnostics only. Collect process totals, never chat, file or window titles.
  if (process.env.MOMENTUM_PERF === "1") {
    const lag = monitorEventLoopDelay({ resolution: 20 });
    lag.enable();
    const sample = setInterval(() => {
      const metrics = app.getAppMetrics();
      const byType: Record<string, { count: number; workingSetMiB: number }> = {};
      for (const proc of metrics) {
        const entry = byType[proc.type] ?? { count: 0, workingSetMiB: 0 };
        entry.count += 1;
        entry.workingSetMiB += Math.round(proc.memory.workingSetSize / 1024);
        byType[proc.type] = entry;
      }
      console.info("[perf]", {
        tier: bootPerformanceProfile.tier,
        processes: metrics.length,
        workingSetMiB: Math.round(metrics.reduce((total, p) => total + p.memory.workingSetSize, 0) / 1024),
        byType,
        mainHeapMiB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        freeMemMiB: Math.round(os.freemem() / 1024 / 1024),
        mainLoopP95Ms: Math.round(lag.percentile(95) / 1e6),
      });
      lag.reset();
    }, 60_000);
    sample.unref();
    app.once("will-quit", () => { clearInterval(sample); lag.disable(); });
  }
  protocol.handle(CHAT_PREVIEW_SCHEME, serveChatHtmlPreview);
  // 先按系统外观应用一次 Dock 图标（仅 macOS；其它平台在 applyDockIcon 内直接返回）。
  // 已知限制：应用有窗口之前调用不会立刻改变可见图标（启动阶段那张 tile 是 macOS 用 bundle 图标画的，
  // 要等窗口出现才重绘）——这步只让那次重绘就用上我们的图标与最接近的主题。
  applyDockIcon(nativeTheme.shouldUseDarkColors ? "dark" : "light");
  // GUI 环境引导:提取用户完整环境(zsh -lic env,含 PATH/JAVA_HOME 等),
  // 供 bash/init.sh/运行面板/环境检查继承
  loadUserEnv();
  // 让主进程的 HTTP 跟随系统代理：Node 原生 fetch 不读系统代理、也不读 HTTPS_PROXY（运行期设也无效），
  // 于是会出现"浏览器授权页成功、程序内换 token 被地区拦截"的错位——详见 services/system-proxy.ts。
  // 必须早于任何网络请求，Windows 手动代理也会在后续请求时按需更新。
  {
    const r = installSystemProxyFetch();
    // 地址要脱敏：代理 URL 允许带 user:pass（企业代理常见），原样打印等于把凭据写进日志/截图
    console.log(`[main] 系统代理: ${r.reason}${r.proxy ? `（${redactProxyUrl(r.proxy)}）` : ""}`);
  }
  // 恢复上次打开的项目（仅在 setup 完成后）
  let startHash: string | undefined;
  const tempStore = new Store();
  await applyUiLanguage(tempStore);
  // 配置迁移在后台进行，不阻塞窗口出现：所有读配置的入口（settings:get / settings:set /
  // agent:*）都经 getNativeConfig 自然等它就绪，「迁移早于任何配置读写」仍然成立。
  // 在此 await 会把窗口出现推迟首次 SDK 冷导入的时长（实测约 9 秒）——与本文件下方
  // 「会话目录对齐 Pi」注释记载的规则（不能在 createWindow 之前 await SDK 导入）同源。
  const configReady = getNativeConfig(tempStore);
  configReady.catch((error) => {
    // 这里会让 EM **完全打不开**，所以错误框必须可操作：只报「配置加载失败」+ 原文的话，
    // 用户既不知道坏的是哪个文件、也不知道备份在哪、下一步做什么——只能重装或来报 bug。
    const dataDir = tempStore.getDataDir();
    const backups = path.join(dataDir, "config-backups");
    const lines = [translateAppText(mainUiI18n, (error as Error).message), "", t("startup.directory", { path: dataDir })];
    if (fs.existsSync(backups)) lines.push(t("startup.backup", { path: backups }));
    lines.push(
      "",
      t("startup.suggestions"),
      t("startup.checkJson"),
      t("startup.reset", { path: dataDir }),
    );
    dialog.showErrorBox(t("startup.failed"), lines.join("\n"));
    app.quit();
  });
  // 会话目录对齐 Pi：① 预热 SessionManager 类（getPiSessionDir 经它向 SDK 取默认路径）
  // ② 把 EM 旧编码目录迁到 Pi 默认编码——必须早于任何会话读写，否则历史会话落在旧目录、
  //    在新编码路径下不可见，故启动时改名并合并。
  // **不能在 createWindow 之前 await**，也别在首屏前就跑：预热要 import SDK（包体大，几乎全是文件 IO），
  // 会把窗口出现与首帧一起推迟。改为「首屏后启动 + 注册会话目录就绪门」：pi-session-dir 的异步会话入口
  // （create/resume/list）先 await 这道门，保证读写发生在迁移之后；门本身在首屏后才放行。
  // 注意：NEW_SESSIONS_DIR 必须与顶部 PI_CODING_AGENT_DIR 推导出的 agentDir/sessions 一致，
  // 否则会话实际落盘目录与本处不一致；改任一处都要同时改另一处。
  // 就绪门现在只等「SDK 预热」完成（旧会话目录迁移已移除）。
  let openSessionBootGate: () => void = () => {};
  const sessionBootGate = new Promise<void>((resolve) => { openSessionBootGate = resolve; });
  armSessionDirReady(
    (async () => {
      await sessionBootGate;
      try {
        await primeSessionManagerClass();
      } catch (e) {
        // 迁移或预热失败不阻断启动：数据保持原样，下次启动重试（迁移幂等）
        console.error("[migrate] 会话目录对齐 Pi 未完成（下次启动重试）:", (e as Error).message);
      }
    })(),
  );
  const settings = tempStore.getSettings();
  const launchArg = parseLaunchDirectory(process.argv, {
    isPackaged: app.isPackaged,
    cwd: process.cwd(),
  });
  if (launchArg.invalidArg) {
    console.warn("[cli] 忽略无效的启动目录参数:", launchArg.invalidArg);
  }
  const initialDirs = [
    ...(launchArg.dirPath ? [launchArg.dirPath] : []),
    ...pendingOpenDirs.splice(0),
  ];
  const extraDirs: string[] = [];

  if (initialDirs.length > 0) {
    const tempProjectService = new ProjectService(tempStore);
    const [firstDir, ...restDirs] = initialDirs;
    extraDirs.push(...restDirs);
    try {
      const project = tempProjectService.import_(firstDir!);
      if (settings.setupComplete) {
        startHash = projectWindowRoute(project.id, {});
        tempStore.setLastProjectId(project.id);
      }
    } catch (error) {
      console.warn("[cli] 冷启动导入目录失败:", error instanceof Error ? error.message : String(error));
    }
  }

  if (!startHash && settings.setupComplete) {
    const lastId = tempStore.getLastProjectId();
    if (lastId) startHash = `/project/${lastId}`;
  }
  const background = app.isPackaged && process.platform === "win32" && process.argv.includes("--mlin-background");
  uiPatches = await startUiPatches(builtRendererEntry(), () => patchBusy());
  const mainWindow = await createWindow(startHash, true, background);
  if (background && !desktopTray?.canRestore()) mainWindow.show();
  appReadyForOpenDir = true;
  // 若启动期间还有额外目录（如 macOS 同时拖入多个目录或启动瞬间触发二次唤起），逐一打开
  const remainingDirs = [...extraDirs, ...pendingOpenDirs.splice(0)];
  for (const dir of remainingDirs) {
    void openDirectoryInApp(dir).catch((error) => {
      console.error("[cli] 打开启动队列目录失败:", error);
    });
  }
  // 首屏渲染完成后再放行「SDK 预热 + 旧会话目录迁移」——两者都要读大量文件，
  // 排在建窗口前面只会把首帧推后（见 runAfterFirstPaint 注释）。
  runAfterFirstPaint(mainWindow, openSessionBootGate);
  runAfterFirstPaint(mainWindow, () => {
    setTimeout(() => {
      if (quitCleanupState !== "idle") return;
      try { cleanupTempCaches(); } catch { /* best effort */ }
      try { require("./services/upload-cache").autoClean(); }
      catch (error) { console.warn("[startup] upload maintenance:", error); }
      void cleanupOrphanCaches().catch(error => console.warn("[startup] cache maintenance:", error));
    }, 2500).unref();
  });
  // 兜底：即使窗口创建/加载环节出意外，也不能让会话目录门永远不开（否则会话列表恒空）。
  setTimeout(openSessionBootGate, 15000).unref?.();

  const updateApplicationMenu = () => {
    if (process.platform === "darwin") {
      const template: Electron.MenuItemConstructorOptions[] = [
        {
          label: "Momentum",
          submenu: [
            { role: "about" as const },
            { label: t("about.getLogs"), click: () => { void saveDiagnostics().catch(() => dialog.showErrorBox("Momentum", t("about.logFailed"))); } },
            { type: "separator" as const },
            { role: "quit" as const },
          ],
        },
        {
          label: t("menu.file"),
          submenu: [
            {
              label: t("menu.newWindow"),
              accelerator: "Cmd+N",
              click: () => createWindow("/?fresh=1"),
            },
            { type: "separator" as const },
            { role: "close" as const },
          ],
        },
        { label: t("menu.edit"), submenu: [{ role: "undo" as const }, { role: "redo" as const }, { type: "separator" as const }, { role: "cut" as const }, { role: "copy" as const }, { role: "paste" as const }, { role: "selectAll" as const }] },
        { label: t("menu.view"), submenu: [{ role: "reload" as const }, { role: "toggleDevTools" as const }, { type: "separator" as const }, { role: "zoomIn" as const }, { role: "zoomOut" as const }, { role: "resetZoom" as const }] },
      ];
      Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    } else {
      // Windows/Linux：移除 Electron 默认菜单栏（File/Edit/View/Window/Help），与 macOS 观感一致
      Menu.setApplicationMenu(null);
    }
  };
  updateApplicationMenu();
  mainUiI18n.on("languageChanged", updateApplicationMenu);
});

app.on("window-all-closed", () => { app.quit(); });

// ── 退出清场 ──
// Electron 主进程退出**不会**带走自己 spawn 的子进程。EM 的常驻子进程有五类：
// ① 后台 shell 注册表（Mint 的 background:true）② 运行面板进程组（run.json 里的 dev server）
// ③ 前台命令通道（bash / install_dependency / shell:exec）④ stdio MCP server（codegraph 等）
// ⑤ **沙盒的 macOS 日志监控**——srt 内部 spawn 的常驻 log stream。前四类由本函数直接杀；
//    第五类只能经 srt 的 reset 释放（见 sandbox/manager 的 releaseSandbox）。漏掉它时主进程照样
//    干净退出，但监控进程会变孤儿（PPID=1）→ LaunchServices 把 Momentum 记为
//    exited-with-subordinates，macOS 26+ 据此在 Dock 上持续提示「仍在后台运行」（2026-09-24 实测）。
// 不收尾的后果：进程成孤儿——占着端口/内存而 EM 再也管不到（下次启动面板显示「未运行」、
// 端口却仍被占），macOS 26+ 还会把「App 退出后仍活跃的后台任务」显性提示给用户。
//
// 时序：before-quit 先 preventDefault 拦住退出 → 异步清场 → 置位后再 app.quit() 放行。
/** 清场总预算：收尾而已，绝不能让用户卡在「点了退出却迟迟不退」 */
const QUIT_CLEANUP_TIMEOUT_MS = 3000;
/** SIGTERM 与 SIGKILL 之间的宽限期：给进程自己清理的机会 */
const QUIT_KILL_GRACE_MS = 300;

let quitCleanupState: "idle" | "running" | "done" = "idle";
/** 退出请求计数：用户再次要求退出（连点退出 / Ctrl+C 第二次）→ 不再等清场 */
let quitRequests = 0;

async function runQuitCleanup(): Promise<void> {
  // 每一步独立失败：某条通道出问题不能拖累其余清理（清场必须走完）
  const step = async (label: string, fn: () => void | Promise<void>): Promise<void> => {
    try { await fn(); } catch (e) { console.warn(`[quit] ${label} 清理失败（忽略）:`, (e as Error).message); }
  };
  // 第一轮信号后父进程可能先退出、登记表随之删项；先冻结进程组，第二轮仍能杀存活的子进程。
  const shellPids = backgroundShellRegistry.list().map((shell) => shell.child?.pid).filter((pid): pid is number => !!pid);
  const processPids = snapshotProcessPids();
  const trackedChildren = snapshotTrackedChildren();

  // 远端、会话与 worker 关闭可并行等待；本地 TERM/KILL 不被它们阻塞。
  const mcpCleanup = step("MCP 客户端", () => closeAllMcpClients());
  const windowsCleanup = step("Windows 沙盒 worker", async () => { await Promise.all([cancelAllWindowsDrafts(), shutdownWindowsExecutionWorkers({ permanent: true })]); });
  const sessionCleanup = step("会话与后台命令", async () => {
    if (!sharedServices) return;
    const shutdown = sharedServices.agentService.shutdown();   // 先发全体取消与 shell TERM，再异步排空会话。
    sharedServices.remoteTerminalService.close();
    await shutdown;
  });
  const logsCleanup = step("diagnostics", closeDiagnostics);
  const draftCleanup = step("草稿", () => composerDrafts.flush());
  const assetCleanup = step("资产预览服务", () => closeAssetPreviews());
  const mobileCleanup = step("手机网页静态服务", () => stopMobileWebService());
  // Mlin 调度器 + 微信通道：先停调度器与长轮询再发 notifystop，让服务端尽快知道本端下线（失败不影响退出）。
  mlinController.dispose();
  const wechatCleanup = step("微信 ClawBot 通道", () => wechatController.dispose());
  await step("运行面板进程", () => { stopAllProcesses("SIGTERM", processPids); });
  await step("命令通道进程", () => { signalTrackedChildren("SIGTERM", trackedChildren); });

  // 宽限后仍活着的补 SIGKILL：后台 shell 的「5s 未退出就强杀」兜底此刻不会执行
  // （主进程马上退出，那个定时器永不触发），所以由清场直接补刀。
  await new Promise((resolve) => setTimeout(resolve, QUIT_KILL_GRACE_MS));
  await step("后台命令强制收尾", () => backgroundShellRegistry.forceKillAll(shellPids));
  await step("运行面板进程强制收尾", () => { stopAllProcesses("SIGKILL", processPids); });
  await step("命令通道进程强制收尾", () => { signalTrackedChildren("SIGKILL", trackedChildren); });
  // 沙盒的常驻监控：位置有两处讲究——必须在进程收尾之后（Linux 侧 reset 会强清 bwrap 挂载点，
  // 子进程还活着时清不安全），又必须排在 MCP 关闭之前（MCP 关闭可能等远端超时，排它后面会被
  // 3s 的清场总预算截断，那就等于没修）。
  await step("沙盒监控", () => releaseSandbox());
  await Promise.all([logsCleanup, mcpCleanup, windowsCleanup, sessionCleanup, assetCleanup, mobileCleanup, wechatCleanup, draftCleanup]);
}

app.on("before-quit", (event) => {
  desktopTray?.beginQuit();
  if (quitCleanupState === "done") return;      // 清场已完成 → 放行，真正退出
  quitRequests++;
  if (quitRequests > 1) {
    // 再次收到退出请求：清场是「尽量收干净」，不能变成「退不掉」的理由——直接放行
    quitCleanupState = "done";
    return;
  }
  event.preventDefault();                        // 先拦住，等清场做完再退
  quitCleanupState = "running";
  void (async () => {
    try {
      await Promise.race([
        runQuitCleanup(),
        new Promise((resolve) => setTimeout(resolve, QUIT_CLEANUP_TIMEOUT_MS)),  // 超时兜底：绝不阻塞退出
      ]);
    } finally {
      quitCleanupState = "done";
      app.quit();
    }
  })();
});

// 异常退出兜底:dev 模式 Ctrl+C(SIGINT)/进程被 SIGTERM 时不触发 before-quit,
// 后台 shell 会变孤儿进程——显式挂信号监听后退出。
// 注意:注册监听会替换 Node 默认行为,必须显式 app.quit()(清场幂等,重复执行无害)
// 具体的收尾动作已统一收在 before-quit 的清场里,这里只负责把退出请求转进去。
process.on("SIGINT", () => { app.quit(); });
process.on("SIGTERM", () => { app.quit(); });

// ── 全局异常兜底 ──
// Electron 主进程无兜底时:未捕获异常/异步拒绝会弹「Uncaught Exception」崩溃框并终止进程
// (窗口全关、未保存状态丢失)。agent 回合类错误已由 agent-service 广播层降级(用户可见),
// 能漏到这里的多是外围一次性异步任务的偶发故障——记日志 + 落盘后保持运行,明确不弹框、不退出。
const GLOBAL_ERR_LOG = path.join(EM_HOME, "logs", "error.log");
function logGlobalError(kind: "uncaughtException" | "unhandledRejection", detail: unknown): void {
  const stack = detail instanceof Error ? `${detail.name}: ${detail.message}\n${detail.stack ?? ""}` : String(detail);
  console.error(`[process] ${kind}:\n${stack}`);
  // 落盘 ~/.momentum/logs/error.log 供事后诊断;超 5MB 滚动为 .old(保留最近一份),防无限增长
  try {
    fs.mkdirSync(path.dirname(GLOBAL_ERR_LOG), { recursive: true });
    if (fs.existsSync(GLOBAL_ERR_LOG) && fs.statSync(GLOBAL_ERR_LOG).size > 5 * 1024 * 1024) {
      fs.rmSync(`${GLOBAL_ERR_LOG}.old`, { force: true });
      fs.renameSync(GLOBAL_ERR_LOG, `${GLOBAL_ERR_LOG}.old`);
    }
    fs.appendFileSync(GLOBAL_ERR_LOG, `[${new Date().toISOString()}] ${kind}\n${stack}\n\n`, "utf-8");
  } catch { /* 日志目录只读/磁盘满时放弃落盘,不影响主流程 */ }
}
// 同一次故障偶发同时触发两类事件(Exception 先、其异步副作用 Rejection 紧随)——
// 对同一错误 1s 内去重,避免双份日志刷屏
let lastGlobalErr = { at: 0, key: "" };
const reportGlobalErr = (kind: "uncaughtException" | "unhandledRejection", detail: unknown): void => {
  const key = detail instanceof Error ? detail.message : String(detail);
  const now = Date.now();
  if (now - lastGlobalErr.at < 1000 && key === lastGlobalErr.key) return;
  lastGlobalErr = { at: now, key };
  record(kind, undefined, undefined, detail instanceof Error ? detail.stack : undefined);
  logGlobalError(kind, detail);
};
process.on("uncaughtException", (err) => reportGlobalErr("uncaughtException", err));
process.on("unhandledRejection", (reason) => reportGlobalErr("unhandledRejection", reason));

app.on("activate", () => {
  if(desktopTray){void desktopTray.showWindows().catch(error=>console.error("[tray] Restore failed:",error));return;}
  // 关光窗口后从 Dock 重开：按主窗口处理，恢复上次的几何状态
  if (BrowserWindow.getAllWindows().length === 0) createWindow(undefined, true);
});

// ── Multi-window IPC ──

async function openProjectWindow(
  projectId: string, sessionId?: string, init?: boolean,
): Promise<void> {
  const hash = projectWindowRoute(projectId, { sessionId, init });
  sharedServices?.store.setLastProjectId(projectId);
  await createWindow(hash);
}

/** 将指定本地目录导入并在桌面端打开（已有窗口则聚焦、有空白欢迎页则复用、否则新开窗口） */
async function openDirectoryInApp(dirPath: string): Promise<void> {
  const validDir = resolveExistingDirectory(dirPath);
  if (!validDir) {
    console.warn("[cli] 目标路径不存在或不是目录，跳过打开:", dirPath);
    return;
  }
  if (!sharedServices) {
    // 窗口尚未创建时先建主窗口，初始化共享服务
    await createWindow(undefined, true);
  }
  if (!sharedServices) return;

  const project = sharedServices.projectService.import_(validDir);
  if (sharedServices.store.getSettings().setupComplete) {
    sharedServices.store.setLastProjectId(project.id);
  }

  if (focusProjectWindow(project.id)) return;

  const emptyWindow = findEmptyWorkspaceWindow();
  if (emptyWindow) {
    loadApp(emptyWindow, projectWindowRoute(project.id, {}), { openDevTools: false });
    focusWindow(emptyWindow);
    return;
  }

  await openProjectWindow(project.id);
}

ipcMain.handle("window:open-project", async (_e, { projectId, sessionId, init }) => {
  await openProjectWindow(projectId, sessionId, init);
});

ipcMain.handle("window:focus-project", (_e, { projectId }: { projectId: string }) => {
  if (typeof projectId !== "string" || !projectId) return false;
  return focusProjectWindow(projectId);
});

ipcMain.handle("window:new", () => {
  createWindow("/?fresh=1");
});

/** Mlin 独立聊天窗：已有则聚焦，否则开新窗（与上游 MiBo 独立窗一致）。 */
ipcMain.handle("window:open-mlin", async (_event, showActivity?:boolean) => {
  const existing = BrowserWindow.getAllWindows().find((win) =>
    !win.isDestroyed() && isPrivateMlinHost(win.webContents));
  if (existing) {
    focusWindow(existing);
    if (showActivity === true) existing.webContents.send("mlin:show-private-activity");
    return;
  }
  await createWindow(showActivity === true ? "/mlin?activity=1" : "/mlin");
});

const editorFileAccess = new EditorFileAccess();
ipcMain.handle("editor:open-current", async (event) => {
  const filePath = editorFileAccess.target(event.sender, event.senderFrame === event.sender.mainFrame);
  const error = await shell.openPath(filePath);
  if (error) throw new Error(error);
});

ipcMain.handle("editor:open", async (_e, filePath?: string) => {
  try {
    // 缺失文件不再静默打开一个空白编辑器。读取完成后才创建窗口。
    const content = filePath ? fs.readFileSync(filePath, "utf-8") : undefined;
    const editorPath = path.join(getResourcesDir(), "em-html-editor", "index.html");
    const editorWin = new BrowserWindow({
      ...initialWindowBounds("editor", screen.getPrimaryDisplay().workArea),
      title: "EM HTML Editor",
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(path.dirname(editorPath), "preload.cjs"),
      },
    });
    syncWindowLimits(editorWin, "editor");
    const editorContents = editorWin.webContents;
    editorFileAccess.register(editorContents, filePath);
    editorContents.once("destroyed", () => editorFileAccess.remove(editorContents));
    watchRendererGone(editorWin);
    await editorWin.loadFile(editorPath, { query: { uiLocale: mainUiI18n.resolvedLanguage ?? "zh-CN" } });
    if (content !== undefined) {
      await editorWin.webContents.executeJavaScript(
        `autoLoad(${JSON.stringify(content)},${JSON.stringify(path.basename(filePath!))},${JSON.stringify(filePath)},${JSON.stringify(filePath ? prototypeBaseUrl(path.dirname(filePath)) : undefined)})`
      );
    }
    editorWin.setMenuBarVisibility(false);
  } catch (error) {
    console.error("[html-editor] 打开失败", error);
    dialog.showErrorBox("EM HTML Editor", `${t("editor.couldNotOpen")}: ${(error as Error).message}`);
  }
});

ipcMain.handle("settings:set-last-project", (_e, { projectId }) => {
  if (sharedServices) sharedServices.store.setLastProjectId(projectId);
});
