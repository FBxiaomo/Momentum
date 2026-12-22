export interface UpdateRelease {
  version: string;
  publishedAt: string | null;
  notes: string;
}

export interface UpdateProgress {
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
export type UpdateAction = "later" | "skip" | "download" | "show-file";
