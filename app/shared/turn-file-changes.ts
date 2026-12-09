export interface TurnFileChange {
  path: string;
  kind: "added" | "modified" | "deleted" | "unknown";
  added: number | null;
  removed: number | null;
  hasDiff: boolean;
}

export interface TurnFileChangeSummary {
  id: string;
  anchorEntryId: string;
  source?: "delegated";
  expiresAt: number;
  truncated?: boolean;
  files: TurnFileChange[];
}

export interface TurnFileChangeDetail {
  path: string;
  diff: string;
}

export interface TurnFileChangesApi {
  list(project: string, sessionId: string): Promise<TurnFileChangeSummary[]>;
  details(project: string, sessionId: string, id: string): Promise<TurnFileChangeDetail[]>;
  onChange(listener: (event: { projectPath: string; sessionId: string }) => void): () => void;
}
