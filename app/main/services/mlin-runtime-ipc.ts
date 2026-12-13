import { app, ipcMain, type IpcMainInvokeEvent, type WebContents } from "electron";
import { MlinRuntime } from "./mlin-runtime";
import type { MlinManagedRuntime } from "./mlin-managed-runtime";

const trustedHosts = new WeakSet<WebContents>();
const privateHosts = new WeakSet<WebContents>();
let privateEntry: string | undefined;
export function trustMlinHost(contents: WebContents, dedicated = false) {
  trustedHosts.add(contents);
  if (dedicated) privateHosts.add(contents);
}
function privateUrl(raw: string): boolean {
  if (!privateEntry) return false;
  try { const url = new URL(raw); const hash = url.hash; url.hash = "";
    return url.href === new URL(privateEntry).href && (hash === "#/mlin" || hash === "#/mlin?activity=1");
  } catch { return false; }
}
export function isPrivateMlinHost(contents: WebContents): boolean {
  return privateHosts.has(contents) && !contents.isDestroyed() && privateUrl(contents.getURL());
}
export function isPrivateMlinCaller(event: IpcMainInvokeEvent): boolean {
  return isPrivateMlinHost(event.sender) && !!event.senderFrame && event.senderFrame === event.sender.mainFrame && privateUrl(event.senderFrame.url);
}

// The primary window multiplexes project and Mlin tabs: a tab is not a security principal.
// Only expose a no-payload local diagnostic here, never chat data or project permissions.
export function registerMlinLocalRuntime(dbFile: string, entry: string, managed?: Pick<MlinManagedRuntime, "list" | "decide" | "pendingApprovalCount">): void {
  privateEntry = entry;
  let runtime: MlinRuntime | undefined;
  const start = () => {
    if (runtime) return runtime;
    const candidate = new MlinRuntime(dbFile);
    try { candidate.start(); } catch (e) { try { candidate.stop(); } catch { /* preserve startup error */ } throw e; }
    runtime = candidate;
    return runtime;
  };
  const authorize = (event: IpcMainInvokeEvent) => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !trustedHosts.has(event.sender)) throw Error("Mlin host required");
    const url = new URL(frame.url), allowed = new URL(entry);
    const route = url.hash.slice(1).split("?")[0];
    url.hash = ""; allowed.hash = "";
    if (url.href !== allowed.href || !/^(?:|\/|\/mlin|\/project\/[^/]+)$/.test(route)) throw Error("Mlin host required");
  };
  // Shared Mlin tab may display a count, but never receives task IDs, prompts or results.
  ipcMain.handle("mlin:managed-runs:pending-count", event => {
    authorize(event);
    return managed?.pendingApprovalCount() ?? 0;
  });
  const privateRuntime = (event: IpcMainInvokeEvent) => {
    if (!isPrivateMlinCaller(event)) throw Error("Private Mlin window required");
    if (!managed) throw Error("Managed runtime unavailable");
    return managed;
  };
  ipcMain.handle("mlin:managed-runs:list", event => privateRuntime(event).list());
  ipcMain.handle("mlin:managed-runs:decide", (event, id:unknown, revision:unknown, decision:unknown) => {
    const service = privateRuntime(event);
    if (typeof id !== "string" || !/^[A-Za-z0-9_.:-]{1,256}$/.test(id) || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 ||
        (decision !== "approve" && decision !== "reject" && decision !== "pause" && decision !== "resume")) throw Error("Invalid managed decision");
    service.decide(id,revision,decision);
  });
  ipcMain.handle("mlin:local-runs:list", event => { authorize(event); return start().list(); });
  ipcMain.handle("mlin:local-runs:enqueue", (event, id: unknown) => {
    authorize(event);
    if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw Error("Invalid request ID");
    start().enqueue(id, 5000);
  });
  // Resume before any panel is opened; diagnostics must not prevent ordinary chat startup.
  try { start(); } catch (e) { console.warn("[mlin-local-runtime] unavailable", e); }
  app.once("will-quit", () => { runtime?.stop(); runtime = undefined; });
}
