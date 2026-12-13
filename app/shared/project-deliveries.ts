export type ProjectDelivery =
  | { kind: "file"; path: string; name: string; sessionId: string; sessionTitle: string }
  | { kind: "html" | "mermaid"; source: string; name: string; sessionId: string; sessionTitle: string };

export interface ProjectDeliveryPage {
  items: ProjectDelivery[];
  nextOffset: number | null;
}
