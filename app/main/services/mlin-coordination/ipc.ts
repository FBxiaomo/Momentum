/**
 * Mlin 协调层 IPC 注册入口（P2 只读协调）。
 *
 * - 独立通道前缀 `mlin:coordination:`。
 * - 授权创建、撤销、审批快照/决定与最小审计仅限独立 Mlin 窗口（复用 `isPrivateMlinCaller`）。
 * - 共享主窗标签只可读取脱敏摘要（pendingCount / activeGrantCount / generation / phase / auditWritable）。
 */

import { app, ipcMain, type IpcMainInvokeEvent } from "electron";
import {
  mlinApprovalDecideInputSchema,
  mlinCreateGrantInputSchema,
  mlinRevokeGrantInputSchema,
  type MlinCoordinationSummary,
  type MlinPrincipal,
} from "../../../shared/mlin-coordination";
import { isPrivateMlinCaller } from "../mlin-runtime-ipc";
import {
  createMlinGrantWithPolicy,
  decideMlinApprovalWithPolicy,
  revokeAllMlinGrantsWithPolicy,
  revokeMlinGrantWithPolicy,
} from "./policy";
import {
  MlinCoordinationProjection,
  type ProjectionProjectRecord,
  type ProjectionRuntimeState,
  type ProjectionTestReceipt,
} from "./projection";
import { MlinCoordinationStore } from "./store";

const NAMESPACE = "mlin:coordination:";

export interface RegisterMlinCoordinationOptions {
  /** 测试或装配层传入 SQLite 路径，默认由 `MOMENTUM_HOME` 派生。 */
  dbFile?: string;
  /** 渲染入口基准 URL，用于校验主窗标签同源路由。 */
  entry: string;
  /** 项目注册表只读读取器。 */
  getProjects?: () => ProjectionProjectRecord[];
  /** 可选运行态探针。 */
  getSessionRuntimeState?: (sessionId: string) => ProjectionRuntimeState | undefined;
  /** 可选结构化测试回执读取器。 */
  getTestReceipt?: (projectId: string, sessionId: string) => ProjectionTestReceipt | undefined;
}

export interface MlinCoordinationHandle {
  store: MlinCoordinationStore;
  projection: MlinCoordinationProjection;
  dispose: () => void;
}

function isAllowedSummaryCaller(event: IpcMainInvokeEvent, entry: string): boolean {
  if (isPrivateMlinCaller(event)) return true;
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame || event.sender.isDestroyed()) return false;
  try {
    const url = new URL(frame.url);
    const allowed = new URL(entry);
    const route = url.hash.slice(1).split("?")[0] ?? "";
    url.hash = "";
    allowed.hash = "";
    return url.href === allowed.href && /^(?:|\/|\/mlin|\/project\/[^/]+)$/.test(route);
  } catch {
    return false;
  }
}

export function registerMlinCoordination(options: RegisterMlinCoordinationOptions): MlinCoordinationHandle {
  const store = new MlinCoordinationStore({ dbFile: options.dbFile });
  const projection = new MlinCoordinationProjection({
    getProjects: options.getProjects ?? (() => []),
    getSessionRuntimeState: options.getSessionRuntimeState,
    getTestReceipt: options.getTestReceipt,
  });
  let closing = false;

  const requirePrivateWindow = (event: IpcMainInvokeEvent): MlinPrincipal => {
    if (closing) throw new Error("Mlin coordination is closing");
    if (!isPrivateMlinCaller(event)) throw new Error("Private Mlin window required");
    return { kind: "desktop-window" };
  };

  ipcMain.handle(`${NAMESPACE}summary`, (event): MlinCoordinationSummary => {
    if (closing) throw new Error("Mlin coordination is closing");
    if (!isAllowedSummaryCaller(event, options.entry)) throw new Error("Mlin host required");
    try {
      return store.getSummary();
    } catch {
      return {
        phase: "p2-readonly",
        available: false,
        readonlyAvailable: false,
        writeAvailable: false,
        generation: 1,
        pendingCount: 0,
        activeGrantCount: 0,
        auditWritable: false,
      };
    }
  });

  ipcMain.handle(`${NAMESPACE}snapshot`, (event) => {
    requirePrivateWindow(event);
    return store.getSnapshot();
  });

  ipcMain.handle(`${NAMESPACE}projects-for-grant`, (event) => {
    requirePrivateWindow(event);
    return projection.listGrantableProjects();
  });

  ipcMain.handle(`${NAMESPACE}grant-create`, (event, input: unknown) => {
    const principal = requirePrivateWindow(event);
    const parsed = mlinCreateGrantInputSchema.parse(input);
    // 设备绑定未接入前，禁止客户端通过自报 deviceId 或通配范围扩权。
    if (parsed.principalKind !== "desktop-tab" || parsed.deviceId ||
        !projection.listGrantableProjects().some(p => p.projectRef === parsed.projectRef)) throw Error("Invalid grant scope");
    return createMlinGrantWithPolicy({ store, principal, input: parsed });
  });

  ipcMain.handle(`${NAMESPACE}grant-revoke`, (event, input: unknown) => {
    const principal = requirePrivateWindow(event);
    const parsed = mlinRevokeGrantInputSchema.parse(input);
    return revokeMlinGrantWithPolicy({ store, principal, id: parsed.id });
  });

  ipcMain.handle(`${NAMESPACE}decide`, (event, input: unknown) => {
    const principal = requirePrivateWindow(event);
    const parsed = mlinApprovalDecideInputSchema.parse(input);
    return decideMlinApprovalWithPolicy({
      store,
      principal,
      id: parsed.id,
      revision: parsed.revision,
      decision: parsed.decision,
    });
  });

  ipcMain.handle(`${NAMESPACE}revoke-all`, (event) => {
    const principal = requirePrivateWindow(event);
    return revokeAllMlinGrantsWithPolicy({ store, principal });
  });

  const dispose = () => {
    if (closing) return;
    closing = true;
    store.close();
  };
  app.once("before-quit", dispose);

  return { store, projection, dispose };
}
