import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { isSessionSummaryRequest, remotePermissionModeSchema, type RemoteCommandEnvelope } from "../../shared/remote-protocol";
import { normalizeExtraModels } from "../../shared/platform-presets";
import type { AgentService } from "./agent-service";
import { getPendingAskSnapshots, respondAsk } from "./agent-service";
import { backgroundShellRegistry } from "./background-shell/registry";
import { getOwnedSessionIds, getRunningSummary } from "./task/registry";
import { broadcast } from "./ipc-broadcast";
import { normalizePermissionMode } from "./permission/execution-context";
import { applySessionPermissionTransition } from "./session-permission-transition";
import {
  archiveSession,
  getSessionInfo,
  renameSession,
  togglePin,
  unarchiveSession,
} from "./session-service";
import { readCache, writeCache } from "./session-cache";
import { readShellLogTail } from "./shell-log";
import type { Store } from "./store";
import type { SessionCoordinator } from "./session-coordinator";
import { bindMobileUploads, trackUpload } from "./upload-cache";
import { type RemoteUploadInbox, unsupportedUpload } from "./remote-attachment-upload";
import { projectSessionFiles, RemoteSessionFiles } from "./remote-session-files";
import { emHome } from "../utils/paths";
import { setMobileView } from "./session-visibility";

const textSchema = z.string().trim().max(100_000).default("");


interface Access {
  app: boolean;
  uploads?: RemoteUploadInbox;
  check: () => void;
}

function modelUnavailable(): never {
  throw Object.assign(new Error("电脑未能切换模型，请检查供应商配置、登录状态和会话是否空闲"), { code: "MODEL_UNAVAILABLE" });
}

function unsupportedModel(): never {
  throw Object.assign(new Error("供应商或模型已不可用，请刷新后重新选择"), { code: "UNSUPPORTED_MODEL" });
}
const attachmentSchema = z.object({
  name: z.string().min(1).max(255),
  kind: z.enum(["image", "doc"]),
  mimeType: z.string().min(1).max(120),
  data: z.string().max(21_000_000),
}).strict();

type RemoteAttachment = z.infer<typeof attachmentSchema>;
type PiImage = { type: "image"; data: string; mimeType: string };

function saveRemoteAttachments(raw: unknown): { markers: string[]; images: PiImage[]; details: Array<{ name: string; path: string; kind: "image" | "doc" }> } {
  const attachments = z.array(attachmentSchema).max(10).default([]).parse(raw);
  const uploadDir = path.join(emHome(), "uploads");
  if (attachments.length) fs.mkdirSync(uploadDir, { recursive: true });
  const markers: string[] = [];
  const images: PiImage[] = [];
  const details: Array<{ name: string; path: string; kind: "image" | "doc" }> = [];
  let totalBytes = 0;
  attachments.forEach((attachment: RemoteAttachment, index) => {
    const buffer = Buffer.from(attachment.data, "base64");
    if (buffer.length > 15 * 1024 * 1024) throw Object.assign(new Error(`${attachment.name} 超过 15 MB`), { code: "ATTACHMENT_TOO_LARGE" });
    totalBytes += buffer.length;
    if (totalBytes > 15 * 1024 * 1024) throw Object.assign(new Error("单次发送的附件总量不能超过 15 MB"), { code: "ATTACHMENT_TOO_LARGE" });
    const safeBase = attachment.name.replace(/[^a-zA-Z0-9._-]/g, "_") || "attachment";
    const storedName = `${Date.now()}-${randomUUID().slice(0, 8)}-${safeBase}`;
    const filePath = path.join(uploadDir, storedName);
    fs.writeFileSync(filePath, buffer);
    trackUpload(storedName, buffer.length);
    markers.push(`[${attachment.kind === "image" ? "Image" : "File"} #${index + 1}: ${filePath}]`);
    details.push({ name: attachment.name, path: filePath, kind: attachment.kind });
    if (attachment.kind === "image") images.push({ type: "image", data: attachment.data, mimeType: attachment.mimeType });
  });
  return { markers, images, details };
}

function dataObject(command: RemoteCommandEnvelope): Record<string, unknown> {
  const data = command.payload.data;
  return typeof data === "object" && data !== null ? data as Record<string, unknown> : {};
}

function requireProjectId(command: RemoteCommandEnvelope): string {
  if (!command.projectId) throw Object.assign(new Error("缺少项目 ID"), { code: "INVALID_COMMAND" });
  return command.projectId;
}

function requireSessionId(command: RemoteCommandEnvelope): string {
  if (!command.sessionId) throw Object.assign(new Error("缺少会话 ID"), { code: "INVALID_COMMAND" });
  return command.sessionId;
}

export class RemoteCommandRouter {
  private readonly files = new RemoteSessionFiles();
  constructor(
    private readonly coordinator: SessionCoordinator,
    private readonly agentService: AgentService,
    private readonly store: Store,
  ) {}

  private async activeSession(projectId: string, sessionId: string, access: Access) {
    // 不依赖手机之前拿到的列表。会话可能在菜单打开期间被电脑端归档。
    const result = await this.coordinator.requireSession(projectId, sessionId, false);
    access.check();
    if (access.app && result.session?.archivedAt) {
      throw Object.assign(new Error("此会话已归档，请先恢复"), { code: "SESSION_ARCHIVED" });
    }
    const guard = () => {
      access.check();
      if (access.app && result.checkActive) result.checkActive();
      else result.check();
    };
    return { ...result, guard };
  }

  private resolveChoice(model: string, requested: unknown, access: Access): string {
    access.check();
    const providers = this.store.getSettings().apiProviders;
    const id = requested === undefined ? providers?.current : requested;
    if (!providers || typeof id !== "string" || !id.trim() || (!access.app && id !== providers.current) ||
        !Object.hasOwn(providers.configs, id) || !model.trim() || model.length > 200 ||
        !providers.configs[id]?.models?.includes(model)) unsupportedModel();
    return id;
  }

  async handle(deviceId: string, command: RemoteCommandEnvelope, isAuthorized: () => boolean,
    uploads?: RemoteUploadInbox, download?: AbortSignal): Promise<unknown> {
    const access: Access = {
      app: !deviceId.startsWith("web-"),
      uploads,
      check: () => {
        if (!isAuthorized?.()) {
          throw Object.assign(new Error("设备授权已失效，请重新连接"), { code: "DEVICE_REVOKED" });
        }
      },
    };
    access.check();
    const name = command.payload.command;
    if (name === "diagnostic.sample") {
      const cpu = () => os.cpus().reduce((sum, item) => ({ idle: sum.idle + item.times.idle,
        total: sum.total + Object.values(item.times).reduce((a, b) => a + b, 0) }), { idle: 0, total: 0 });
      const before = cpu();
      await new Promise(resolve => setTimeout(resolve, 250));
      const after = cpu();
      const elapsed = after.total - before.total;
      return { cpuPercent: elapsed > 0 ? Math.max(0, Math.min(100, Math.round(100 * (1 - (after.idle - before.idle) / elapsed)))) : null,
        memoryPercent: Math.round(100 * (1 - os.freemem() / os.totalmem())) };
    }
    if (name === "session.view") {
      const { viewerId } = z.object({ viewerId: z.string().min(1).max(80).regex(/^[a-zA-Z0-9-]+$/) }).parse(command.payload.data);
      if (command.sessionId) (await this.activeSession(requireProjectId(command), command.sessionId, access)).guard();
      setMobileView(deviceId, viewerId, command.sessionId ?? null, command.connectionId, command.sequence);
      return { ok: true };
    }
    if (name === "project.listOpen") return this.coordinator.listOpenProjects();
    if (name === "project.list") return this.coordinator.listProjects();
    if (name === "project.open") {
      const projectId = requireProjectId(command);
      // Older apps send this before browsing. Acknowledge access without touching desktop UI.
      this.coordinator.requireProject(projectId);
      return { ok: true, projectId };
    }
    if (name === "session.list") {
      if (dataObject(command).archivedTitles === true) {
        if (!access.app || !isSessionSummaryRequest(command)) {
          throw Object.assign(new Error("请使用已配对的手机查看归档标题"), { code: "UNSUPPORTED_COMMAND" });
        }
        const archivedTitles = await this.coordinator.listArchivedTitles(requireProjectId(command));
        access.check();
        return { archivedTitles };
      }
      return isSessionSummaryRequest(command)
        ? this.coordinator.listProjectSessions(requireProjectId(command), true)
        : this.coordinator.listProjectSessions(requireProjectId(command));
    }
    if (name === "session.snapshot") {
      const data = dataObject(command);
      const projectId = requireProjectId(command);
      const sessionId = requireSessionId(command);
      let page: { beforeId: string; size: number } | undefined;
      if (access.app && data.view === "android" && data.historyBeforeId !== undefined) {
        const size = data.historyPageSize === undefined ? 48 : data.historyPageSize;
        if (typeof data.historyBeforeId !== "string" || !data.historyBeforeId.trim() ||
            typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) {
          throw Object.assign(new Error("无效的历史分页参数"), { code: "INVALID_HISTORY_PAGE" });
        }
        page = { beforeId: data.historyBeforeId, size };
      }
      const snapshot = await this.coordinator.getSessionSnapshot(projectId, sessionId,
        data.view === "android", data.historyLimit, data.historyAnchor, access.app, page);
      access.check();
      const snapshotWithDefault = !snapshot.cache?.permissionMode && this.readOnlyDefault()
        ? { ...snapshot, cache: { contextUsage: null, updatedAt: 0, ...snapshot.cache, permissionMode: "readonly" } }
        : snapshot;
      if (!access.app || data.view !== "android") return snapshotWithDefault;
      const { path: root } = this.coordinator.requireProject(projectId);
      const messages = projectSessionFiles({ projectId, sessionId, root }, snapshotWithDefault.messages, data.sessionFiles === true);
      // 向前翻页只回传这一页及滚动边界，不覆盖当前运行状态、模型或增量流游标。
      return page ? { messages, history: snapshotWithDefault.history } : { ...snapshotWithDefault, messages };
    }
    if (name === "session.upload.chunk" || name === "session.upload.cancel") {
      if (!access.app || !uploads) unsupportedUpload();
      const projectId = requireProjectId(command);
      const { sessionId, connectionId } = command;
      const data = dataObject(command);
      const root = this.coordinator.requireProject(projectId).path;
      const owner = { projectId, root, sessionId, deviceId, connectionId };
      if (name === "session.upload.cancel") {
        uploads.cancel(owner, data.uploadId);
        return { ok: true };
      }
      // 第一片绑定项目和已有会话。后续片逐次核对绑定，在真正发送前再检查一次会话。
      if (sessionId && data.files !== undefined) {
        const result = await this.activeSession(projectId, sessionId, access);
        result.guard();
        if (result.project.path !== root) throw Object.assign(new Error("项目已变更，请重新选择"), { code: "PROJECT_NOT_FOUND" });
      }
      access.check();
      return uploads.append(owner, data);
    }
    if (name === "session.file.read") {
      if (!access.app) throw Object.assign(new Error("请使用已授权的 App 查看文件"), { code: "UNSUPPORTED_COMMAND" });
      const projectId = requireProjectId(command);
      const sessionId = requireSessionId(command);
      const { project, guard } = await this.activeSession(projectId, sessionId, access);
      guard();
      const owner = { projectId, sessionId, root: project.path };
      const chunk = await this.files.read(owner, deviceId, command.connectionId, command.payload.data, guard, download);
      guard();
      if (this.coordinator.requireProject(projectId).path !== owner.root)
        throw Object.assign(new Error("此项目已变更，请重新选择"), { code: "PROJECT_NOT_FOUND" });
      return chunk;
    }
    if (name === "session.create") {
      this.coordinator.requireProject(requireProjectId(command));
      const settings = this.store.getSettings();
      const current = settings.apiProviders?.current;
      const config = current ? settings.apiProviders?.configs[current] : undefined;
      const model = config?.model && config.models?.includes(config.model) ? config.model : settings.model;
      return {
        draftId: `draft-${randomUUID()}`,
        permissionMode: normalizePermissionMode(settings.chatPermissionMode),
        thinkingLevel: settings.chatThinkingLevel ?? "medium",
        model,
        provider: current ?? null,
      };
    }
    if (name === "session.send") return this.send(command, deviceId, access);
    if (name === "session.steer") return this.steer(command, deviceId, access);
    if (name === "session.abort") return this.abort(command, access);
    if (name === "session.setModel") return this.setModel(command, access);
    if (name === "session.setThinking") return this.setThinking(command, access);
    if (name === "session.setPermission") return this.setPermission(command, access);
    if (name === "session.answerAsk") return this.answerAsk(command, access);
    if (name === "session.rename") return this.rename(command, access);
    if (name === "session.pin") return this.pin(command, access);
    if (name === "session.archive") return this.archive(command, access);
    if (name === "shell.stop") return this.stopShell(command, access);
    if (name === "shell.readLog") return this.readShellLog(command, access);
    if (name === "delegation.stop") return this.stopDelegation(command, access);
    if (name === "capability.models") return this.models(access, dataObject(command).scope === "configured");
    throw Object.assign(new Error(`不支持的命令：${name}`), { code: "UNSUPPORTED_COMMAND" });
  }

  private async send(command: RemoteCommandEnvelope, deviceId: string, access: Access): Promise<unknown> {
    const projectId = requireProjectId(command);
    const data = dataObject(command);
    const text = textSchema.parse(data.text);
    const staged = data.attachmentUploadId !== undefined;
    if (staged && (!access.app || !access.uploads || data.attachments !== undefined)) unsupportedUpload();
    const resumed = command.sessionId ? await this.activeSession(projectId, command.sessionId, access) : undefined;
    const project = resumed?.project ?? this.coordinator.requireProject(projectId);
    const originalPath = project.path;
    const guard = resumed?.guard ?? (() => {
      access.check();
      if (this.coordinator.requireProject(projectId).path !== originalPath) {
        throw Object.assign(new Error("项目已变更，请重新选择"), { code: "PROJECT_NOT_FOUND" });
      }
    });
    guard();
    // 旧手机不认识自动审查，续聊只能继承会话权限。修改权限统一走显式命令。
    const bound = command.sessionId ? readCache(command.sessionId) : undefined;
    const requested = remotePermissionModeSchema.optional().parse(data.permissionMode);
    const inherited = bound?.permissionMode ? normalizePermissionMode(bound.permissionMode)
      : this.readOnlyDefault() ? "readonly" : "standard";
    // 已有 App 会话必须显式切档，发送消息不能绕过授权和权限切换流程。
    const permission = command.sessionId && (access.app || inherited === "readonly")
      ? inherited : requested ?? inherited;
    let model: { model: string; provider: string } | undefined;
    if (!command.sessionId && (data.model !== undefined || data.provider !== undefined)) {
      if (typeof data.model !== "string") unsupportedModel();
      const provider = this.resolveChoice(data.model, data.provider, access);
      model = { model: data.model, provider };
    } else if (command.sessionId && data.provider !== undefined) {
      if (typeof data.model !== "string" || bound?.provider !== this.resolveChoice(data.model, data.provider, access) ||
          data.model !== bound?.model) unsupportedModel();
    }
    const attachments = staged
      ? access.uploads!.take({ deviceId, projectId, root: project.path, sessionId: command.sessionId,
          connectionId: command.connectionId }, data.attachmentUploadId)
      : data.attachments;
    const attached = saveRemoteAttachments(attachments);
    if (!text && attached.markers.length === 0) throw Object.assign(new Error("消息或附件不能为空"), { code: "INVALID_COMMAND" });
    const agentText = [...attached.markers, ...(text ? [text] : [])].join("\n");
    const result = await this.agentService.sendMessage(
      project.path,
      agentText,
      command.sessionId ?? null,
      permission,
      "mobile",
      model,
      attached.images.length ? attached.images : undefined,
      typeof data.thinkingLevel === "string" ? data.thinkingLevel : undefined,
      undefined, undefined, undefined, undefined,
      undefined, undefined, undefined, false, undefined, guard,
    );
    guard();
    bindMobileUploads(projectId, result.sessionId, attached.details);
    broadcast("agent:stream", {
      type: "user_message",
      sessionId: result.sessionId,
      chatId: result.chatId,
      text: text || attached.details.map((item) => item.name).join("、"),
      timestamp: Date.now(),
      details: { source: "mobile", sourceDeviceId: deviceId, messageId: randomUUID(), attachments: attached.details },
    });
    return result;
  }

  private async steer(command: RemoteCommandEnvelope, deviceId: string, access: Access): Promise<{ ok: true }> {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { guard } = await this.activeSession(projectId, sessionId, access);
    guard();
    const data = dataObject(command);
    const text = textSchema.parse(data.text);
    const attached = saveRemoteAttachments(data.attachments);
    if (!text && attached.markers.length === 0) throw Object.assign(new Error("消息或附件不能为空"), { code: "INVALID_COMMAND" });
    const agentText = [...attached.markers, ...(text ? [text] : [])].join("\n");
    await this.agentService.steer(sessionId, agentText, attached.images.length ? attached.images : undefined, guard);
    guard();
    bindMobileUploads(projectId, sessionId, attached.details);
    broadcast("agent:stream", {
      type: "user_message",
      sessionId,
      text: text || attached.details.map((item) => item.name).join("、"),
      timestamp: Date.now(),
      details: { source: "mobile", sourceDeviceId: deviceId, messageId: randomUUID(), attachments: attached.details },
    });
    return { ok: true };
  }

  private async abort(command: RemoteCommandEnvelope, access: Access): Promise<{ ok: true }> {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { guard } = await this.activeSession(projectId, sessionId, access);
    guard();
    const result = await this.agentService.abort(sessionId, { clearQueue: true, rewind: true });
    if (result?.stopTimedOut) throw Object.assign(new Error("停止未确认完成，请稍后重试"), { code: "ABORT_TIMEOUT" });
    return { ok: true };
  }

  private async setModel(command: RemoteCommandEnvelope, access: Access) {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { project, guard: checkSession } = await this.activeSession(projectId, sessionId, access);
    const data = dataObject(command);
    const model = z.string().min(1).max(200).parse(data.model);
    const provider = this.resolveChoice(model, data.provider, access);
    const guard = () => {
      checkSession();
      if (this.resolveChoice(model, data.provider, access) !== provider) unsupportedModel();
      if (this.agentService.getChatStatus(sessionId) === "running") {
        throw Object.assign(new Error("请等当前回复结束后再切换模型"), { code: "SESSION_BUSY" });
      }
    };
    guard();
    // SDK 的底层错误可能含连接地址等私有配置，只允许返回本层生成的说明。
    const active = await this.agentService.activateSession(sessionId, project.path).catch(modelUnavailable);
    guard();
    if (active === null) modelUnavailable();
    try {
      await this.agentService.setModel(sessionId, model, provider, guard);
    } catch {
      guard();
      modelUnavailable();
    }
    broadcast("agent:remote-settings-changed", { sessionId, model, provider, revision: readCache(sessionId)?.updatedAt });
    return { ok: true, model, provider };
  }

  private async setThinking(command: RemoteCommandEnvelope, access: Access) {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { project, guard: checkSession } = await this.activeSession(projectId, sessionId, access);
    const level = z.string().min(1).max(32).parse(dataObject(command).level);
    checkSession();
    const active = await this.agentService.activateSession(sessionId, project.path).catch(modelUnavailable);
    checkSession();
    if (active === null) modelUnavailable();
    if (this.agentService.getChatStatus(sessionId) === "running") throw Error("请等当前回复结束后再调整思考强度");
    const supported = this.agentService.getThinkingInfo(sessionId)?.available;
    if (supported?.length && !supported.includes(level)) {
      throw Object.assign(new Error("当前模型不支持该思考等级"), { code: "UNSUPPORTED_THINKING_LEVEL" });
    }
    this.agentService.setThinkingLevel(sessionId, level);
    const actual = this.agentService.getThinkingInfo(sessionId)?.level;
    if (actual !== level) {
      throw Object.assign(new Error("思考强度未生效，请按当前模型支持的等级重新选择"), { code: "UNSUPPORTED_THINKING_LEVEL" });
    }
    writeCache(sessionId, { thinkingLevel: actual });
    // 桌面端订阅该事件以实时刷新输入卡片；远程修改也应走同一条更新路径。
    broadcast("agent:thinking-level-changed", { sessionId, level, available: supported });
    broadcast("agent:remote-settings-changed", { sessionId, thinkingLevel: level, revision: readCache(sessionId)?.updatedAt });
    return { ok: true, level };
  }

  private readOnlyDefault(): boolean {
    return normalizePermissionMode(this.store.getSettings().chatPermissionMode) === "readonly";
  }

  private async setPermission(command: RemoteCommandEnvelope, access: Access) {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { guard: checkSession } = await this.activeSession(projectId, sessionId, access);
    const guard = () => {
      checkSession();
      if (this.agentService.getChatStatus(sessionId) === "running") throw Error("请等任务结束后再调整权限");
    };
    guard();
    const mode = remotePermissionModeSchema.parse(dataObject(command).mode);
    await applySessionPermissionTransition(sessionId, { permissionMode: mode }, this.agentService, guard);
    broadcast("agent:permission-mode-changed", { sessionId, mode });
    broadcast("agent:remote-settings-changed", { sessionId, permissionMode: mode, revision: readCache(sessionId)?.updatedAt });
    return { ok: true, permissionMode: mode };
  }

  private async answerAsk(command: RemoteCommandEnvelope, access: Access): Promise<{ ok: true }> {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { guard } = await this.activeSession(projectId, sessionId, access);
    guard();
    const data = dataObject(command);
    const requestId = z.string().uuid().parse(data.requestId);
    if (!getPendingAskSnapshots(sessionId).some((ask) => ask.requestId === requestId)) {
      throw Object.assign(new Error("问题已关闭或不属于该会话"), { code: "ASK_CLOSED" });
    }
    const answers = z.array(z.object({
      questionId: z.string().min(1).max(128),
      values: z.array(z.string().max(5_000)).max(20),
    })).nullable().parse(data.answers);
    respondAsk(requestId, answers);
    return { ok: true };
  }

  /** 停止后台命令——与桌面端 ShellBar 的停止按钮同一条底层（registry.stop）。
   *  破坏性操作，先按会话归属校验：只有该会话（或其名下子会话）拥有的后台命令能被停。 */
  private async stopShell(command: RemoteCommandEnvelope, access: Access): Promise<{ ok: true }> {
    const { sessionId, guard } = await this.requireOwnedSession(command, access);
    guard();
    const shellId = z.string().min(1).max(128).parse(dataObject(command).shellId);
    const owned = getOwnedSessionIds(sessionId);
    const target = backgroundShellRegistry.list().find((shell) => shell.id === shellId);
    if (!target || !target.sessionId || !owned.has(target.sessionId)) {
      throw Object.assign(new Error("后台命令不存在或不属于该会话"), { code: "SHELL_NOT_FOUND" });
    }
    // source=user：停止来自用户操作（手机上的停止按钮），中止通知显示「已由用户中止」
    backgroundShellRegistry.stop(shellId, "user");
    return { ok: true };
  }

  /**
   * 读后台命令输出的尾部（手机端的「查看完整输出」弹层）。
   * 归属校验与 shell.stop 完全同一条：只能读本会话（含其子会话）发起过的命令。
   * **只接受 shellId，不回传本机日志路径**——手机不需要它，多暴露一份本机路径没有收益。
   */
  private async readShellLog(command: RemoteCommandEnvelope, access: Access): Promise<{ content: string; truncated: boolean }> {
    const { sessionId, guard } = await this.requireOwnedSession(command, access);
    guard();
    const shellId = z.string().min(1).max(128).parse(dataObject(command).shellId);
    const owned = getOwnedSessionIds(sessionId);
    const target = backgroundShellRegistry.list().find((shell) => shell.id === shellId);
    if (!target || !target.sessionId || !owned.has(target.sessionId)) {
      throw Object.assign(new Error("后台命令不存在或不属于该会话"), { code: "SHELL_NOT_FOUND" });
    }
    return readShellLogTail(target.logPath);
  }

  /** 停止委派中的单个任务——与桌面端 AgentBar 的停止按钮同一条底层（stopDelegationTask）。 */
  private async stopDelegation(command: RemoteCommandEnvelope, access: Access): Promise<{ ok: true }> {
    const { sessionId, guard } = await this.requireOwnedSession(command, access);
    guard();
    const data = dataObject(command);
    const delegationId = z.string().uuid().parse(data.delegationId);
    const taskIndex = z.number().int().min(0).parse(data.taskIndex);
    const owned = getOwnedSessionIds(sessionId);
    const target = getRunningSummary().tasks.find((task) =>
      task.delegationId === delegationId && task.index === taskIndex);
    if (!target || !target.sessionId || !owned.has(target.sessionId)) {
      throw Object.assign(new Error("委派任务不存在或不属于该会话"), { code: "DELEGATION_NOT_FOUND" });
    }
    await this.agentService.stopDelegationTask(delegationId, taskIndex);
    return { ok: true };
  }

  /** 破坏性命令的前置校验：项目可访问 + 该会话确实属于该项目，返回会话 ID（归属比对基准）。
   *  用 getOwnedSessionIds 而不是直接 `===`：停子会话里的后台命令/委派也应被允许
   *  （与停命令工具、权限收紧「谁拥有谁」同一口径），同时子会话控制不了父会话。 */
  private async requireOwnedSession(command: RemoteCommandEnvelope, access: Access) {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { guard } = await this.activeSession(projectId, sessionId, access);
    guard();
    return { sessionId, guard };
  }

  private async rename(command: RemoteCommandEnvelope, access: Access): Promise<{ ok: true }> {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { project, guard } = await this.activeSession(projectId, sessionId, access);
    guard();
    const title = z.string().trim().min(1).max(200).parse(dataObject(command).title);
    await renameSession(sessionId, title, project.path, undefined, guard);
    guard();
    broadcast("session:list-changed", { projectId, sessionId, action: "renamed" });
    return { ok: true };
  }

  private async pin(command: RemoteCommandEnvelope, access: Access): Promise<{ ok: true }> {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { project, guard } = await this.activeSession(projectId, sessionId, access);
    guard();
    const desired = z.boolean().parse(dataObject(command).pinned);
    const current = await getSessionInfo(sessionId, project.path);
    guard();
    if (!current || current.sessionId !== sessionId) throw Object.assign(new Error("会话不可用"), { code: "SESSION_NOT_FOUND" });
    if (!!current.pinnedAt !== desired) togglePin(sessionId);
    broadcast("session:list-changed", { projectId, sessionId, action: desired ? "pinned" : "unpinned" });
    return { ok: true };
  }

  private async archive(command: RemoteCommandEnvelope, access: Access): Promise<{ ok: true }> {
    const projectId = requireProjectId(command);
    const sessionId = requireSessionId(command);
    const { check } = await this.coordinator.requireSession(projectId, sessionId, false);
    access.check();
    check();
    const archived = z.boolean().parse(dataObject(command).archived);
    if (archived && access.app && this.agentService.getChatStatus(sessionId) === "running") {
      throw Object.assign(new Error("执行中的会话暂不能归档"), { code: "SESSION_BUSY" });
    }
    if (archived) archiveSession(sessionId); else unarchiveSession(sessionId);
    broadcast("session:list-changed", { projectId, sessionId, action: archived ? "archived" : "unarchived" });
    return { ok: true };
  }

  private async models(access: Access, requestAll: boolean): Promise<unknown> {
    const settings = this.store.getSettings().apiProviders;
    const current = settings?.current ?? null;
    const all = access.app && requestAll;
    const configs = Object.entries(settings?.configs ?? {}).filter(([id, cfg]) =>
      (all || id === current) && id.trim() && cfg.models?.some(m => m.trim() && m.length <= 200));
    const providers = await Promise.all(configs.map(async ([id, config]) => {
      const labels = new Map<string, string>();
      if (config.presetId && config.presetId !== "custom") {
        try {
          const { getPiModels } = await import("./pi-init");
          for (const item of await getPiModels(config.presetId, this.store)) if (item.name) labels.set(item.id, item.name);
        } catch { /* 目录暂不可用时仍可按模型 ID 选择。 */ }
      }
      for (const item of normalizeExtraModels(config.extraModels)) labels.set(item.id, item.name);
      const ids = [...new Set(config.models.filter(m => m.trim() && m.length <= 200))];
      // 严格的公开字段白名单。仅提供显示名称、模型和思考级别，不透传配置对象。
      return {
        id, name: config.name || id, currentModel: ids.includes(config.model) ? config.model : ids[0],
        models: await Promise.all(ids.map(async model => ({
          id: model, name: labels.get(model) ?? model,
          thinkingLevels: await this.agentService.getModelThinkingSupport(model, id),
        }))),
      };
    }));
    access.check();
    return {
      features: { sessionView: true, projectBrowse: true, backgroundProjects: true, mlinChat: true,
        sessionProviders: all, sessionFiles: access.app, autoReview: access.app },
      currentProvider: current, providers,
    };
  }
}
