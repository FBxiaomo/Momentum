export interface UpdatePreferences {
  channel: "stable" | "rc";
  source: "auto" | "github" | "proxy";
}
export interface DiagnosticState {
  bytes: number;
  until: number;
}
export interface DiagnosticExport {
  report: string;
  bytes: number;
  name: string;
}
export interface SupportApi {
  uiPatch?: {
    ready: () => Promise<number>;
    onPrepare: (handler: () => Promise<boolean>) => () => void;
  };
  updatePreferences: (patch?: Partial<UpdatePreferences>) => Promise<UpdatePreferences>;
  diagnostics: (action?: "verbose" | "normal" | "clear") => Promise<DiagnosticState>;
  exportLogs: (hours?: number, note?: string) => Promise<DiagnosticExport | null>;
  revealLogs: () => Promise<void>;
  reportFault: (kind: "boundary" | "error" | "rejection", stack?: string) => void;
}

export interface UpdateRelease {
  version: string;
  publishedAt: string | null;
  notes: string;
}

export interface UpdateProgress {
  source?: "github" | "proxy";
  percent: number;
  bytesPerSecond: number;
}

export interface UpdateOffer {
  release: UpdateRelease;
  currentVersion: string;
  status: "available" | "downloading" | "downloaded" | "error";
  progress?: UpdateProgress;
}

export interface UpdateSnapshot {
  offer: UpdateOffer | null;
  visible: boolean;
}

export type UpdateCheckResult = "available" | "current" | "failed" | "disabled";
export type UpdateAction = "later" | "skip" | "download" | "install" | "cancel";
