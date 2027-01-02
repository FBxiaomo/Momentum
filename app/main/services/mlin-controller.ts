/**
 * Mlin 个人桌面助理的主进程控制器。
 *
 * 与 `MlinService` 的分工（同 `WechatController`）：
 * - 本文件负责 Electron 生命周期、广播与 IPC 注册
 * - `MlinService` 负责纯领域状态（工作区、配置、主会话绑定、定时任务调度）
 */

import { BrowserWindow, ipcMain, shell, type IpcMainInvokeEvent } from "electron";
import { appEventBus } from "./app-event-bus";
import { isPrivateMlinCaller, isPrivateMlinHost } from "./mlin-runtime-ipc";
import type { MlinManagedAction } from "../../shared/mlin-managed-runtime";
import { MlinService, type MlinServiceDeps } from "./mlin-service";
import type { MlinConfigPatch, MlinScheduleInput, MlinStatus, MlinWechatNotice, MlinWechatNoticeResult, MlinWechatTarget } from "../../shared/mlin";

export interface MlinControllerDeps {
  managed?: MlinServiceDeps["managed"];
  executeScheduledPrompt: NonNullable<MlinServiceDeps["executeScheduledPrompt"]>;
  notifyWechat: (targetKey: string, notice: MlinWechatNotice) => Promise<MlinWechatNoticeResult>;
  listWechatTargets: () => MlinWechatTarget[];
  resolveWechatTarget: (targetKey: string) => MlinWechatTarget | undefined;
}

export class MlinController {
  private service: MlinService | null = null;

  configure(deps: MlinControllerDeps): void {
    if (this.service) return;
    this.service = new MlinService({
      managed:deps.managed,
      executeScheduledPrompt: deps.executeScheduledPrompt,
      notifyWechat: deps.notifyWechat,
      listWechatTargets: deps.listWechatTargets,
      resolveWechatTarget: deps.resolveWechatTarget,
      onStatusChange: (status) => this.broadcastStatus(status),
      log: (message) => console.log(`[mlin] ${message}`),
      logError: (message, error) => console.error(`[mlin] ${message}`, error ?? ""),
    });
    this.service.ensureWorkspace();
    this.service.startScheduler();
  }

  private requireService(): MlinService {
    if (!this.service) {
      this.service = new MlinService({
        onStatusChange: (status) => this.broadcastStatus(status),
      });
    }
    return this.service;
  }

  private broadcastStatus(status?: MlinStatus): void {
    const full=status ?? this.getStatus(), redacted=publicMlinStatus(full);
    appEventBus.publish("mlin:status-changed",redacted);
    for(const win of BrowserWindow.getAllWindows()) {
      if(win.isDestroyed() || win.webContents.isDestroyed()) continue;
      try { win.webContents.send("mlin:status-changed",isPrivateMlinHost(win.webContents)?full:redacted); }
      catch { /* Window may have closed between enumeration and send. */ }
    }
  }

  isManagedCurrent(action:MlinManagedAction) { return this.requireService().isManagedCurrent(action); }
  primeManaged() { this.requireService().primeManaged(); }
  getWorkspacePath(): string {
    return this.requireService().getWorkspacePath();
  }

  getStatus(): MlinStatus {
    return this.requireService().getStatus();
  }

  getPrimarySessionId(): string | null {
    return this.requireService().getPrimarySessionId();
  }

  setPrimarySessionId(sessionId: string | null): MlinStatus {
    return this.requireService().setPrimarySessionId(sessionId);
  }

  resetPrimarySession(): MlinStatus {
    return this.requireService().resetPrimarySession();
  }

  updateConfig(patch: MlinConfigPatch): MlinStatus {
    return this.requireService().updateConfig(patch);
  }

  addSchedule(input: MlinScheduleInput): MlinStatus {
    return this.requireService().addSchedule(input);
  }

  updateSchedule(id: string, patch: Partial<MlinScheduleInput>): MlinStatus {
    return this.requireService().updateSchedule(id, patch);
  }

  removeSchedule(id: string): MlinStatus {
    return this.requireService().removeSchedule(id);
  }

  async runScheduleNow(id: string): Promise<MlinStatus> {
    return this.requireService().runScheduleNow(id);
  }

  async openWorkspaceDir(): Promise<void> {
    const dir = this.getWorkspacePath();
    const error = await shell.openPath(dir);
    if (error) throw new Error(error);
  }

  dispose(): void {
    this.service?.stopScheduler();
  }
}

export function publicMlinStatus(status:MlinStatus): MlinStatus {
  const {managedIdentity: _identity,...config} = status.config;
  void _identity;
  return {...status,config:{...config,schedules:config.schedules.filter(s=>!s.managed).map(({lastSummary:_summary,...schedule})=>{void _summary;return schedule;})}};
}
export const mlinController = new MlinController();

export function registerMlinIpc(controller: MlinController = mlinController): void {
  const view=(event:IpcMainInvokeEvent,status:MlinStatus)=>isPrivateMlinCaller(event)?status:publicMlinStatus(status);
  const guard=(event:IpcMainInvokeEvent,id?:string,managed?:boolean)=>{
    if (!isPrivateMlinCaller(event) && (managed || (id && controller.getStatus().config.schedules.some(s=>s.id===id && s.managed)))) throw Error("请在 Mlin 独立窗口管理受审批的任务。");
  };
  ipcMain.handle("mlin:get-status", event => view(event,controller.getStatus()));
  ipcMain.handle("mlin:update-config", (event, patch: MlinConfigPatch) => view(event,controller.updateConfig(patch ?? {})));
  ipcMain.handle("mlin:set-primary-session", (event, { sessionId }: { sessionId: string | null }) =>
    view(event,controller.setPrimarySessionId(sessionId ?? null)));
  ipcMain.handle("mlin:reset-primary-session", event => view(event,controller.resetPrimarySession()));
  ipcMain.handle("mlin:add-schedule", (event, input: MlinScheduleInput) => { guard(event,undefined,input.managed);return view(event,controller.addSchedule(input)); });
  ipcMain.handle("mlin:update-schedule", (event, { id, patch }: { id: string; patch: Partial<MlinScheduleInput> }) => { guard(event,id,patch?.managed);return view(event,controller.updateSchedule(id, patch ?? {})); });
  ipcMain.handle("mlin:remove-schedule", (event, { id }: { id: string }) => {guard(event,id);return view(event,controller.removeSchedule(id));});
  ipcMain.handle("mlin:run-schedule", async (event, { id }: { id: string }) => {guard(event,id);return view(event,await controller.runScheduleNow(id));});
  ipcMain.handle("mlin:open-workspace", () => controller.openWorkspaceDir());
}
