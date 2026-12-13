export type AttachmentPreview =
  | { kind: "image"; dataUrl: string }
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "unavailable"; reason: "missing" | "unsupported" | "too-large" };
