import { DialogCloseButton } from "./components/ui/DialogCloseButton";
import { appMessage } from "./lib/i18n";
import { appText } from "./lib/i18n";
import { uiText, useUiLocale } from "./lib/i18n";
import { useState, useEffect, lazy, Suspense } from "react";
import { HashRouter, Routes, Route } from "react-router-dom";
import { ProjectPage } from "./pages/ProjectPage";
if (typeof window !== "undefined") {
  window.addEventListener("error", e => window.electronAPI?.app?.support?.reportFault("error", e.error instanceof Error ? e.error.stack : undefined));
  window.addEventListener("unhandledrejection", e => window.electronAPI?.app?.support?.reportFault("rejection", e.reason instanceof Error ? e.reason.stack : undefined));
}
const MlinTaskPage = lazy(() => import("./pages/MlinTaskPage").then((mod) => ({ default: mod.MlinTaskPage })));
const MlinWindowPage = lazy(() => import("./pages/MlinWindowPage").then((mod) => ({ default: mod.MlinWindowPage })));
const OnboardingPage = lazy(() => import("./pages/OnboardingPage").then((mod) => ({ default: mod.OnboardingPage })));
import { ErrorBoundary } from "./components/ErrorBoundary";
import { MigrationIncomingModal } from "./components/device/MigrationIncomingModal";
import { PairRequestModal } from "./components/device/PairRequestModal";
import { ConfirmHost } from "./components/ui/ConfirmDialog";
import {CloseToTrayPrompt} from "./components/CloseToTrayPrompt";
import { MobilePairRequestModal } from "./components/device/MobilePairRequestModal";
import { ToastHost, toast, toastError } from "./components/ui/Toast";
import { SplashOverlay } from "./components/SplashOverlay";
import { PiExtensionPromptHost } from "./components/settings/PiExtensionPromptHost";
import { NotificationHost } from "./components/NotificationHost";
import { AppUpdateDialog } from "./components/AppUpdateDialog";
import { useSettingsStore } from "./stores/settings-store";
import { shouldToastExtensionError } from "./lib/pi-extension-error";
import { restoreWorkspaceTabs, useTabStore } from "./stores/tab-store";
import { useDelegationStore } from "./stores/delegation-store";
import { UiPatchBridge, type RestoredWorkspace } from "./lib/ui-patch";

export function App({ restoredWorkspace }: { restoredWorkspace?: RestoredWorkspace } = {}): JSX.Element {
  useUiLocale();
  useEffect(() => window.electronAPI.piExtension.onError((error) => {
    // 初始化阶段的扩展失败（加载/注册）每个会话都会重报一次，属于后台状态：只进「设置 → 插件 → 扩展」
    // 的红字，不在聊天里弹（MCP 提醒同一口径）。运行期钩子的失败仍然照弹。
    if (!shouldToastExtensionError(error.event)) return;
    toastError(uiText("ui.App.piExtensionError", { v0: error.event, v1: appMessage(error.error) }));
  }), []);
  useEffect(() => window.electronAPI.piExtension.onNotice((notice) => toast(notice.message)), []);
  const [setupComplete, setSetupComplete] = useState(
    localStorage.getItem("momentum_setup_complete") === "true"
  );
  // 接收端迁移弹窗(全局监听,不依赖具体项目页)
  const [incomingTransfer, setIncomingTransfer] = useState<{ transferId: string; fromName: string; projectName: string; fileCount: number; totalSize: number; sessionCount: number } | null>(null);
  // 发送端迁移回执提示(接收端恢复完成/失败)
  const [receipt, setReceipt] = useState<{ ok: boolean; text: string } | null>(null);

  // Restore persisted settings (model list, API keys, etc.) on startup.
  // Also fall back to main-process setupComplete if localStorage was lost
  // (e.g. after Electron userData path change or cache clear).
  // settingsLoaded 到位前不渲染任何页面：dev 下渲染层跑在 http://localhost:端口，
  // localStorage 与打包版（file://）不是同一个域，那枚标记往往不存在——
  // 若先按 setupComplete=false 渲染，就会先闪一下引导页再被切走。
  // 初值沿用 localStorage：标记已在就无需等异步结果（打包版启动不白一下），只有“不知道”时才闸住。
  const [settingsLoaded, setSettingsLoaded] = useState(
    () => localStorage.getItem("momentum_setup_complete") === "true"
  );
  useEffect(() => window.electronAPI.settings.onComposerPredictions?.(settings => {
    useSettingsStore.getState().syncComposerPredictions(settings);
  }), []);

  // 原生设置（供应商/模型/思考等级）首次投影完整后重取一次：启动首屏那次读取走的是
  // 「文件降级视图」（模型运行时尚未建立），缺的是运行时才发现的内置 provider 与动态模型。
  // 必须排在下面那次 loadFromElectron **之前**建立订阅，否则广播可能早于订阅而漏收。
  useEffect(() => window.electronAPI.settings.onNativeReady?.(() => {
    void useSettingsStore.getState().loadFromElectron().catch(() => { /* 重取失败保留降级结果 */ });
  }), []);

  useEffect(() => {
    useSettingsStore.getState().loadFromElectron()
      .then(() => {
        const fromMain = useSettingsStore.getState().setupComplete;
        if (fromMain && !setupComplete) {
          localStorage.setItem("momentum_setup_complete", "true");
          setSetupComplete(true);
        }
      })
      .catch((e: unknown) => {
        // 读取失败不能把界面卡在启动态：按“未完成设置”处理，交给引导页
        console.error("[App] 加载设置失败:", e);
      })
      .finally(() => setSettingsLoaded(true));
  }, []);

  // 委派/shell 状态全局订阅(App 常驻)——不能只在 ChatPanel 订阅:
  // 所有 tab 关闭时无订阅者,广播无人接收,store 残留旧状态,重开 tab 显示假活跃。
  // store 存全量(带 sessionId),组件按会话过滤。
  useEffect(() => {
    const off1 = window.electronAPI.agent.onDelegationCount((data) => {
      useDelegationStore.getState().setAgentTasks(data.tasks);
    });
    const off2 = window.electronAPI.agent.onShellCount((data) => {
      useDelegationStore.getState().setShellTasks(data);
    });
    // 刷新后广播不重播（主进程只在状态变化时发）——挂载时主动拉取一次快照。
    // 订阅先建立、拉取后到：快照作为初始值，随后到达的事件覆盖它（事件为权威）。
    let live = true;
    // 运行快照可能早于标签备份到达，只有两者都到齐才知道哪些后台会话需要加载。
    void Promise.all([window.electronAPI.agent.getRunningState(), restoreWorkspaceTabs()]).then(([s]) => {
      if (!live) return;
      const { tabs, activeTabId, setSessionRunning } = useTabStore.getState();
      for (const sid of s.runningSessionIds ?? []) {
        if (tabs.some(tab => tab.sessionId === sid && tab.id !== activeTabId)) setSessionRunning(sid, true);
      }
      useDelegationStore.getState().setAgentTasks(s.delegations.tasks);
      useDelegationStore.getState().setShellTasks(s.shells);
    }).catch((e) => { console.error("[app] 拉取运行态快照失败:", e); });
    return () => { live = false; off1(); off2(); };
  }, []);

  useEffect(() => {
    const handler = () => setSetupComplete(true);
    window.addEventListener("momentum-setup-complete", handler);
    return () => window.removeEventListener("momentum-setup-complete", handler);
  }, []);

  // 接收端迁移弹窗事件订阅
  useEffect(() => {
    const unsubIncoming = window.electronAPI.migration.onIncoming((d) => {
      setIncomingTransfer(d);
    });
    return () => { unsubIncoming(); };
  }, []);

  // 发送端迁移回执订阅(接收端恢复完成 → 提示)
  useEffect(() => {
    const unsubReceipt = window.electronAPI.migration.onReceipt((d) => {
      setReceipt({
        ok: d.ok,
        text: d.ok
          ? uiText("ui.App.transferCompleteRestoredOnTheTargetDevice", { v0: d.projectName ?? "", v1: d.projectPath ?? "" })
          : uiText("ui.App.transferFailed", { v0: (d.failures && d.failures.length > 0 ? d.failures.join("；") : uiText("ui.extra.receiveRestoreFailed")) }),
      });
      setTimeout(() => setReceipt(null), 8000);
    });
    return () => { unsubReceipt(); };
  }, []);

  // 接收端迁移完成订阅 → 显示迁移完成卡片(模板文案 + 复制,用户粘贴发送给 Mint)
  const [migrateDone, setMigrateDone] = useState<{ projectName: string; projectPath: string; originPath: string; fromName: string; sessionRestoredCount: number } | null>(null);
  useEffect(() => {
    const unsubCompleted = window.electronAPI.migration.onCompleted((d) => {
      setMigrateDone(d);
    });
    return () => { unsubCompleted(); };
  }, []);

  // Windows 防火墙放行提示(项目迁移/连接手机,各通道一次,可关闭)
  const [firewallHint, setFirewallHint] = useState<number | null>(null);
  useEffect(() => {
    return window.electronAPI.onFirewallHint(({ port }) => setFirewallHint(port));
  }, []);

  return (
    <ErrorBoundary>
      <div id="app-shell">
        <HashRouter>
          {!settingsLoaded ? null : !setupComplete ? (
            <Suspense fallback={null}>
              <Routes>
                <Route path="*" element={<OnboardingPage />} />
              </Routes>
              <UiPatchBridge setupComplete={false} />
            </Suspense>
          ) : (
            <Suspense fallback={null}>
              <Routes>
                <Route path="/" element={<ProjectPage restoredWorkspace={restoredWorkspace} />} />
                <Route path="/project/:projectId" element={<ProjectPage restoredWorkspace={restoredWorkspace} />} />
                {/* Mlin 独立聊天窗（主进程 window:open-mlin 打开） */}
                <Route path="/mlin/task/:projectId/:todoId/:createdAt" element={<MlinTaskPage />} />
                <Route path="/mlin" element={<MlinWindowPage />} />
              </Routes>
              <UiPatchBridge setupComplete />
            </Suspense>
          )}
        </HashRouter>
        {/* 配对请求弹窗(全局,接收端确认) */}
        <PairRequestModal />
        {/* 手机（App / 浏览器）配对请求：窗口级弹窗，面板关着也能确认 */}
        <MobilePairRequestModal />
        {/* 全局确认框与轻提示（替换 window.confirm / window.alert 的系统弹窗） */}
        <ConfirmHost />
        <CloseToTrayPrompt />
        <PiExtensionPromptHost />
        {/* 桌面通知与提示音：回合完成 / 需要批准 / Agent 提问三个节点 */}
        <NotificationHost />
        <AppUpdateDialog />
        <ToastHost />
        {/* 迁移回执提示(发送端,3-5s 自动消失)。无描边:靠投影 + 底色分层;
            失败态保留 danger 描边——危险语义元素的描边按约定不参与去边框 */}
        {receipt && (
          <div role="status" className={`md-toast fixed bottom-6 left-1/2 -translate-x-1/2 z-toast motion-toast-in ${receipt.ok ? "" : "is-danger border border-danger-border"}`}>
            {appText(receipt.text)}
          </div>
        )}
        {/* 迁移完成卡片(接收端):模板文案 + 复制,用户粘贴发送给 Mint 对齐上下文 */}
        {migrateDone && (
          <div className="no-drag fixed inset-0 z-dialog bg-black/40 flex items-center justify-center modal-overlay" onMouseDown={() => setMigrateDone(null)}>
            <div className="bg-[var(--modal-fill)] rounded-[var(--radius-lg)] shadow-2xl modal-card overflow-hidden flex flex-col" style={{ width: 520, maxHeight: "85vh" }} onMouseDown={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between px-5 pt-4 pb-2 shrink-0 bg-[var(--color-surface-alt)]">
                <h2 className="text-sm font-semibold text-text-primary">{uiText("ui.App.transferComplete")}</h2>
                <DialogCloseButton onClick={() => setMigrateDone(null)} />
              </div>
              <div className="px-5 py-2 text-xs text-text-secondary">
                {uiText("ui.App.projectRestored", { name: migrateDone.projectName, path: migrateDone.projectPath, sessions: migrateDone.sessionRestoredCount > 0 ? uiText("ui.App.sessionsRestored", { v0: migrateDone.sessionRestoredCount }) : "" })}</div>
              <div className="px-5 py-2 flex-1 overflow-y-auto">
                {/* 通知正文:普通文本(div+pre-wrap 保换行)——不是代码块,不用 pre 的等宽/边框外观 */}
                <div className="whitespace-pre-wrap select-text text-xs leading-relaxed text-text-primary">
{`【环境变更通知】

本项目已经迁移到另一台电脑，会话记录${migrateDone.sessionRestoredCount > 0 ? "（" + migrateDone.sessionRestoredCount + " 个）" : ""}与项目文件已完整迁移。

原开发设备的会话历史、任务状态（task.json）、项目文件（docs/源码/配置）
都已同步到当前这台电脑。你现在所在的这台电脑，就是迁移的目标设备。

注意事项：
1. 项目路径已变更为 ${migrateDone.projectPath}——记忆中旧路径（${migrateDone.originPath}）已失效，读写以新路径为准
2. 原 git 仓库未迁移，需重新 git init；如有远程仓库（GitHub 等），重新配置 remote origin
3. 任务进度以 task.json 为唯一真相，重新核对（历史对话中的进度快照仅供参考）
4. 平台差异：换行符/可执行权限/包管理器/工具链按本机环境
5. 建议先读一遍项目结构（README/task.json/docs），确认环境后再继续`}
                </div>
              </div>
              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border shrink-0">
                <button className="px-4 py-1.5 rounded-full text-text-secondary hover:bg-surface-hover transition-colors text-sm" onClick={() => setMigrateDone(null)}>
                  {uiText("common.close")}</button>
                <button
                  className="px-5 py-1.5 rounded-full btn-accent transition-colors text-sm font-medium"
                  onClick={async () => {
                    const text = `【环境变更通知】

本项目已经迁移到另一台电脑，会话记录${migrateDone.sessionRestoredCount > 0 ? "（" + migrateDone.sessionRestoredCount + " 个）" : ""}与项目文件已完整迁移。

原开发设备的会话历史、任务状态（task.json）、项目文件（docs/源码/配置）
都已同步到当前这台电脑。你现在所在的这台电脑，就是迁移的目标设备。

注意事项：
1. 项目路径已变更为 ${migrateDone.projectPath}——记忆中旧路径（${migrateDone.originPath}）已失效，读写以新路径为准
2. 原 git 仓库未迁移，需重新 git init；如有远程仓库（GitHub 等），重新配置 remote origin
3. 任务进度以 task.json 为唯一真相，重新核对（历史对话中的进度快照仅供参考）
4. 平台差异：换行符/可执行权限/包管理器/工具链按本机环境
5. 建议先读一遍项目结构（README/task.json/docs），确认环境后再继续`;
                    await navigator.clipboard.writeText(text).catch(() => {});
                    setMigrateDone(null);
                  }}
                >
                  {uiText("ui.App.copyAndClose")}</button>
              </div>
            </div>
          </div>
        )}
        {/* Windows 防火墙放行提示(项目迁移/连接手机端口,各通道一次) */}
        {firewallHint !== null && (
          <div role="status" className="md-toast fixed top-3 left-1/2 -translate-x-1/2 z-toast flex items-center gap-3 motion-toast-in">
            <span>{uiText("ui.App.projectTransfersAndPhoneConnectionsRequireWindows")}{firewallHint}{uiText("ui.App.selectPrivateNetworksAndAllowAccessWhen")}</span>
            <button className="opacity-80 hover:opacity-100 shrink-0" onClick={() => setFirewallHint(null)}>✕</button>
          </div>
        )}
        {/* 接收端迁移确认弹窗(全应用层) */}
        <MigrationIncomingModal
          incoming={incomingTransfer}
          onClose={() => setIncomingTransfer(null)}
          onAccept={async (transferId, targetPath) => {
            const r = await window.electronAPI.migration.accept(transferId, targetPath);
            return r;
          }}
          onReject={async (transferId) => {
            await window.electronAPI.migration.reject(transferId);
            setIncomingTransfer(null);
          }}
        />
        {/* 启动模糊加载层：至少完整播放 1 次 1.8s 周期且设置就绪后平滑淡出 */}
        <SplashOverlay ready={settingsLoaded} />
      </div>
    </ErrorBoundary>
  );
}
