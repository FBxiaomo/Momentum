import type { AgentSession } from "../pi-sdk";
import { usesWindowsMxc } from "../sandbox/windows-mxc-mode";
import type { PermissionMode } from "./access-policy";
import { readonlyDenyReason } from "./agent-permission-service";

/** Only hide tools that cannot run at all. Argument checks still run at execution. */
export function toolAvailable(name: string, mode: PermissionMode, platform: string = process.platform): boolean {
  if (mode === "readonly") {
    // Memory and experience retain their query actions.
    return readonlyDenyReason(name, { action: "search" }) === null;
  }
  return !(name === "bash" && usesWindowsMxc(platform, mode));
}

const refreshers = new WeakMap<AgentSession, () => void>();

export function syncPermissionTools(session: AgentSession): void {
  refreshers.get(session)?.();
}

export function bindPermissionTools(session: AgentSession, liveMode: () => PermissionMode): void {
  const setActive = session.setActiveToolsByName.bind(session);
  const hidden = new Set<string>();
  // Also constrain explicit tool selections and extension-driven updates.
  session.setActiveToolsByName = names => {
    const mode = liveMode();
    setActive(names.filter(name => toolAvailable(name, mode)));
  };
  const refresh = () => {
    const mode = liveMode();
    const active = session.getActiveToolNames();
    const candidates = [...new Set([...active, ...hidden])];
    const next = candidates.filter(name => toolAvailable(name, mode));
    if (next.length !== active.length || next.some((name, i) => name !== active[i])) setActive(next);
    hidden.clear();
    for (const name of candidates) if (!toolAvailable(name, mode)) hidden.add(name);
  };
  refreshers.set(session, refresh);
  refresh();
}
