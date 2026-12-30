import { z } from "zod";

export const REMOTE_PROTOCOL_VERSION = 1 as const;

export const remotePermissionModeSchema = z.enum(["readonly", "standard", "full"]);
// 仅已认证的 App 可选择自动审查。旧版及 Web 保持原有权限集合。
export const remoteAppPermissionModeSchema = z.enum([...remotePermissionModeSchema.options, "auto-review"]);

export const remoteCommandNameSchema = z.enum([
  "project.listOpen",
  "diagnostic.sample",
  "project.list",
  "project.open",
  "session.list",
  "session.create",
  "session.snapshot",
  "session.file.read",
  "session.upload.chunk",
  "session.upload.cancel",
  "session.view",
  "session.send",
  "session.steer",
  "session.abort",
  "session.setModel",
  "session.setThinking",
  "session.setPermission",
  "session.answerAsk",
  "session.rename",
  "session.pin",
  "session.archive",
  "shell.stop",
  "shell.readLog",
  "delegation.stop",
  "capability.models",
  "mlin.documents.list",
  "mlin.documents.read",
  "mlin.chat.status",
  "mlin.chat.authorize",
  "mlin.chat.send",
  "mlin.chat.close",
]);

export type RemoteCommandName = z.infer<typeof remoteCommandNameSchema>;

/** 手机只能提交已出现于当前会话的标识，不能传入电脑端路径。 */
export const remoteFileReadSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,256}\.[A-Za-z0-9_-]{43}$/),
  offset: z.number().int().nonnegative().max(15 * 1024 * 1024),
  revision: z.string().uuid().optional(),
}).strict();

export interface RemoteSessionFile {
  id: string;
  name: string;
  mime: string;
  /** 原 Markdown 链接的目标，仅供渲染已显示的链接。 */
  target?: string;
  /** 发出附件的标记文件名，不含目录。 */
  attachment?: string;
  inline?: boolean;
  preview?: string;
}

export interface RemoteSessionFileChunk {
  id: string; name: string; mime: string;
  offset: number; size: number; revision: string; data: string;
}

const idSchema = z.string().min(1).max(128);

export const remoteEnvelopeSchema = z.object({
  version: z.literal(REMOTE_PROTOCOL_VERSION),
  connectionId: idSchema,
  sequence: z.number().int().nonnegative(),
  sentAt: z.number().int().nonnegative(),
  kind: z.enum(["command", "result", "event", "snapshot"]),
  requestId: idSchema.optional(),
  projectId: idSchema.optional(),
  sessionId: idSchema.optional(),
  // payload 有意留作 unknown：命令与事件的载荷类型目前在两端各自声明，尚未收敛到本文件。
  // 改协议字段时请顺手把对应的载荷类型搬来此处由两端共用——曾因各自声明漂移过两处（thinking 形状、ask-request 缺字段）。
  payload: z.unknown(),
}).strict();

export type RemoteEnvelope = z.infer<typeof remoteEnvelopeSchema>;

export const remoteCommandEnvelopeSchema = remoteEnvelopeSchema.extend({
  kind: z.literal("command"),
  requestId: idSchema,
  payload: z.object({
    command: remoteCommandNameSchema,
    data: z.unknown().optional(),
  }).strict(),
});

export type RemoteCommandEnvelope = z.infer<typeof remoteCommandEnvelopeSchema>;

/** Native drawer metadata read. Unlike browsing a web project, it never selects a project. */
export function isSessionSummaryRequest(command: RemoteCommandEnvelope): boolean {
  const data = command.payload.data as { summaryOnly?: unknown } | undefined;
  return command.payload.command === "session.list" && data?.summaryOnly === true;
}

export interface RemoteOpenProject {
  id: string;
  name: string;
  status: "setup" | "development" | "completed";
}

/** project.list 的全部项目：open 表示桌面端当前是否有该项目的窗口。
 *  仅描述窗口状态，不影响会话访问。旧端的 project.open 只校验项目。 */
export interface RemoteProject extends RemoteOpenProject {
  open: boolean;
}

export interface RemotePendingAsk {
  requestId: string;
  sessionId: string;
  questions: Array<{
    id: string;
    question: string;
    options?: Array<{ value: string; label: string }>;
  }>;
  allowCustom: boolean;
  createdAt: number;
}

/** 会话思考等级（快照与 agent:thinking-level-changed 事件同一形状）。
 *  生效值字段名是 `level`——两端曾各写一套（一端 level、一端 current），字段名对不上时
 *  编译期发现不了，只能靠线上表现为「取不到、回落到默认等级」。 */
export interface RemoteThinkingInfo {
  level?: string;
  available?: string[];
}

export function parseRemoteEnvelope(input: unknown): RemoteEnvelope {
  return remoteEnvelopeSchema.parse(input);
}

