/** 保留全部打开的标签用于广播和关页回收。值为 null 表示正在查看，否则记录进入后台的时刻。 */
const desktop = new Map<number, { open: Map<string, number | null>; valid: () => boolean }>();
const mobile = new Map<string, { deviceId: string; sessionId: string | null; expires: number; connectionId: string; sequence: number; timer: ReturnType<typeof setTimeout> }>();
const LEASE_MS = 45_000;

export function setDesktopSessions(id: number, open: string[], valid: () => boolean = () => true, release?: (id: string) => void, activeSessionId?: string | null): boolean {
  const previous = desktop.get(id);
  const next = new Map<string, number | null>();
  const now = Date.now();
  for (const sid of open) {
    // 旧调用方未上报激活项时保守保护。标题等元数据改变不能重新开始空闲计时。
    const active = activeSessionId === undefined || activeSessionId === sid;
    next.set(sid, active ? null : previous?.open.get(sid) ?? now);
  }
  desktop.set(id, { open: next, valid });
  if (previous && release) for (const sid of previous.open.keys()) if (!next.has(sid)) release(sid);
  return !previous;
}
export function removeDesktopSessions(id: number, release?: (id: string) => void): void {
  const previous = desktop.get(id);
  desktop.delete(id);
  if (previous && release) for (const sid of previous.open.keys()) release(sid);
}
export function setMobileView(deviceId: string, viewerId: string, sessionId: string | null, connectionId: string, sequence: number): void {
  const key = `${deviceId}:${viewerId}`;
  const old = mobile.get(key);
  if (old?.connectionId === connectionId && old.sequence >= sequence) return;
  if (old) clearTimeout(old.timer);
  const timer = setTimeout(() => { if (mobile.get(key)?.timer === timer) mobile.delete(key); }, LEASE_MS);
  timer.unref?.();
  mobile.set(key, { deviceId, sessionId, connectionId, sequence, expires: Date.now() + LEASE_MS, timer });
}
export function removeMobileConnection(deviceId: string, connectionId: string): void {
  for (const [key, view] of mobile) if (view.deviceId === deviceId && view.connectionId === connectionId) { clearTimeout(view.timer); mobile.delete(key); }
}
// Unknown viewers (including a newly bound session) fall back to full delivery.
export function desktopAudience(sessionId: string) {
  const ids = new Set<number>();
  for (const [id, view] of desktop) if (view.open.has(sessionId) && view.valid()) ids.add(id);
  return ids;
}
export function isSessionOpenElsewhere(sessionId: string): boolean {
  for (const view of desktop.values()) if (view.open.has(sessionId) && view.valid()) return true;
  return hasMobileViewer(sessionId);
}

/** 只要任意窗口仍在查看或刚切入后台，或手机租约仍有效，就不能按空闲会话释放。 */
export function isSessionInUse(sessionId: string, idleBefore: number): boolean {
  for (const view of desktop.values()) {
    const since = view.open.get(sessionId);
    if (since !== undefined && (since === null || since > idleBefore) && view.valid()) return true;
  }
  return hasMobileViewer(sessionId);
}

function hasMobileViewer(sessionId: string): boolean {
  const now = Date.now();
  for (const view of mobile.values()) if (view.expires > now && view.sessionId === sessionId) return true;
  return false;
}
