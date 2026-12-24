export interface LiteComponentStatus {
  systemRuntime: boolean;
  installed: boolean;
  installedBytes: number;
  freeBytes: number;
  downloadBytes?: number;
  percent?: number;
  busy: boolean;
}
