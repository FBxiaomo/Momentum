export type ToastTone = "notice" | "error";
export interface ToastItem { id: number; message: string; mark?: "branch"; tone: ToastTone }

/** One live announcement at a time. Background chatter cannot replace an error. */
export function createToastQueue() {
  const listeners = new Set<() => void>();
  let nextId = 0;
  let current: ToastItem | null = null;
  const waiting: ToastItem[] = [];
  const emit = () => listeners.forEach(listener => listener());
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => current,
    enqueue(message: string, tone: ToastTone = "notice", mark?: "branch") {
      if (!message.trim() || [current, ...waiting].some(t => t && t.message === message && t.mark === mark && t.tone === tone)) return;
      const item = { id: ++nextId, message, tone, mark };
      if (!current) { current = item; emit(); return; }
      // Keep order within each severity; a new error can interrupt an ordinary message.
      if (tone === "error" && current.tone !== "error") {
        waiting.unshift(current); current = item;
      } else if (tone === "error") {
        const at = waiting.findIndex(t => t.tone !== "error");
        waiting.splice(at === -1 ? waiting.length : at, 0, item);
      } else { waiting.push(item); }
      // A toast is transient feedback, not an event log. Source-level errors remain at the control.
      if (waiting.length > 6) {
        const oldestNotice = waiting.findIndex(t => t.tone === "notice");
        waiting.splice(oldestNotice === -1 ? 0 : oldestNotice, 1);
      }
      emit();
    },
    finish(id: number) {
      if (current?.id !== id) return;
      current = waiting.shift() ?? null;
      emit();
    },
  };
}
