import { isPermissionModeTightening, normalizePermissionMode } from "./permission/execution-context";
import { readCache, writeClientCache, type SessionCache } from "./session-cache";
import { withSessionCreationLock } from "./session-permission-gate";

interface PermissionTransitionService {
  sandboxSessionIdentity(sessionId: string): object | undefined;
  stopSandboxPrewarm(sessionId: string): Promise<void>;
  revokeElevatedExecution(sessionId: string): Promise<void>;
  refreshPermissionMcp(sessionId: string): Promise<void>;
  refreshPermissionTools(sessionId: string): void;
  schedulePermissionToolRebuild(sessionId: string, closingFull?: boolean): void;
}

const transitions = new Map<string, Promise<void>>();
export async function waitForSessionPermissionTransition(sessionId: string): Promise<void> {
  while (transitions.has(sessionId)) await transitions.get(sessionId)?.catch(() => undefined);
}

export function applySessionPermissionTransition(sessionId: string, data: Partial<SessionCache>, service: PermissionTransitionService, guard?: () => void): Promise<void> {
  const run = (transitions.get(sessionId) ?? Promise.resolve()).catch(() => undefined)
    .then(() => transition(sessionId, data, service, guard));
  transitions.set(sessionId, run);
  const remove = () => { if (transitions.get(sessionId) === run) transitions.delete(sessionId); };
  void run.then(remove, remove);
  return run;
}

async function transition(sessionId: string, data: Partial<SessionCache>, service: PermissionTransitionService, guard?: () => void): Promise<void> {
  let preparedSession: object | undefined;
  const next = data.permissionMode;
  if (next === undefined || !["standard", "readonly", "auto-review", "full"].includes(next)) throw Error("会话权限无效");
  for (;;) {
    const step = await withSessionCreationLock(async () => {
      guard?.();
      const previous = normalizePermissionMode(readCache(sessionId)?.permissionMode);
      const session = service.sandboxSessionIdentity(sessionId);
      if (session && session !== preparedSession && previous === "standard" && next !== "standard") {
        const cleanup = service.stopSandboxPrewarm(sessionId);
        void cleanup.catch(() => undefined);
        return { session, cleanup };
      }
      writeClientCache(sessionId, data);
      if (previous !== next) service.refreshPermissionTools(sessionId);
      const leavingSandbox = previous === "standard" && (next === "auto-review" || next === "full");
      const closingFull = previous === "full" && next !== "full";
      if (leavingSandbox || closingFull || (previous === "readonly" && next !== "readonly") ||
          (previous !== "full" && next === "full")) {
        service.schedulePermissionToolRebuild(sessionId, closingFull);
      }
      return {
        tighten: isPermissionModeTightening(previous, next),
        refreshMcp: !!session && leavingSandbox,
      };
    });
    if (!step.cleanup) {
      if (step.tighten) await service.revokeElevatedExecution(sessionId);
      if (step.refreshMcp) {
        guard?.();
        await service.refreshPermissionMcp(sessionId);
      }
      return;
    }
    await step.cleanup;
    preparedSession = step.session;
  }
}
