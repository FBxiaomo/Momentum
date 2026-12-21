export type ChatFileLinkResult =
  | { kind: "opened" }
  | { kind: "error"; reason: "missing" | "denied" | "restricted" | "openFailed" }
  | { kind: "preview"; path: string; name: string }
  | { kind: "revealed" }
  | null;
