export type ChatFileLinkResult =
  | { kind: "preview"; path: string; name: string }
  | { kind: "revealed" }
  | null;
