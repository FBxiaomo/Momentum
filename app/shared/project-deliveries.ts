export type ProjectDelivery =
  | { kind: "file"; path: string; name: string; sessionId: string; sessionTitle: string }
  | { kind: "html" | "mermaid"; source: string; name: string; sessionId: string; sessionTitle: string };

export interface ProjectDeliveryPage {
  items: ProjectDelivery[];
  nextOffset: number | null;
}

export interface ChatDeliveryFile {
  path: string;
  relative: string;
  name: string;
  size: number;
}

export type ChatDeliveryAction = "inspect" | "open" | "reveal";

/** Only document formats supported by the project dock. Never scripts or shortcuts. */
export const deliveryDocument = /\.(?:md|markdown|txt|html?|json|csv|tsv|pdf|docx|xlsx|pptx|odt|ods|odp|png|jpe?g|webp|gif)$/i;
