import { useSyncExternalStore } from "react";

export type ChatViewMode = "work" | "code";
const key = "momentum.chat-view-mode";
const changed = "momentum:chat-view-mode";
let temporaryMode: ChatViewMode | undefined;

function readMode(): ChatViewMode {
  if (temporaryMode) return temporaryMode;
  try { return window.localStorage.getItem(key) === "work" ? "work" : "code"; }
  catch { return "code"; }
}

function subscribe(notify: () => void): () => void {
  function onStorage(event: StorageEvent) {
    if (event.key === key || event.key === null) {
      temporaryMode = undefined;
      notify();
    }
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(changed, notify);
  };
}

export function setChatViewMode(mode: ChatViewMode): void {
  if (readMode() === mode) return;
  try {
    window.localStorage.setItem(key, mode);
    temporaryMode = undefined;
  } catch { temporaryMode = mode; }
  window.dispatchEvent(new Event(changed));
}

const ignoreChanges = () => () => {};
const codeMode = (): ChatViewMode => "code";

export function useChatViewMode(fixed?: ChatViewMode): ChatViewMode {
  return useSyncExternalStore(fixed ? ignoreChanges : subscribe, fixed ? () => fixed : readMode, fixed ? () => fixed : codeMode);
}
