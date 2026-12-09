export interface ChatQueueAttachment {
  name: string;
  path: string;
  dataUrl?: string;
  kind: "image" | "doc";
}

export interface ChatQueueDraft {
  text: string;
  attaches: ChatQueueAttachment[];
}

export interface ChatQueueSubmission extends ChatQueueDraft {
  prompt: string;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
}

export interface ChatQueueItem {
  id: string;
  text: string;
  filenames: string[];
}

export interface ChatQueueSnapshot {
  sessionId: string;
  items: ChatQueueItem[];
  failed?: boolean;
}

export type ChatQueueAction = "guide" | "edit" | "delete";
