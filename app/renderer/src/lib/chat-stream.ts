type Listener = (event: StreamEvent) => void;

// Cross the Electron context bridge once per snapshot. Panels still check live run IDs.
const listeners = new Set<Listener>();
let disconnect: (() => void) | undefined;

export function subscribeChatStream(listener: Listener) {
  listeners.add(listener);
  disconnect ??= window.electronAPI.agent.onStream(event => {
    for (const receive of listeners) {
      try { receive(event); } catch (error) { console.error("[stream]", error); }
    }
  });
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      disconnect?.();
      disconnect = undefined;
    }
  };
}
