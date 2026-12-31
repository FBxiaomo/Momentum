export const chatFileLinkSelector = 'a.chat-file-link[data-chat-file-path][href="#"]';
export const chatFileTargetSelector = `${chatFileLinkSelector}, [data-chat-delivery-card][data-chat-file-path]`;

export const chatFileLinkActions = ["open", "reveal", "browser"] as const;
export type ChatFileLinkAction = typeof chatFileLinkActions[number];

export function isBrowserFileLink(path: string): boolean {
  return /\.html?$/i.test(path);
}

export type ChatFileLinkResult =
  | { kind: "opened" }
  | { kind: "error"; reason: "missing" | "denied" | "restricted" | "openFailed" }
  | { kind: "preview"; path: string; name: string }
  | { kind: "revealed" }
  | null;
