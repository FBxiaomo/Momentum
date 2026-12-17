import type { UpdateAction, UpdateCheckResult, UpdateOffer, UpdateProgress, UpdateSnapshot } from "../../shared/app-update";
import type { GitHubRelease } from "./github-releases";

interface UpdateControllerOptions {
  enabled: boolean;
  currentVersion: string;
  lookup: () => Promise<GitHubRelease | null>;
  autoOwner: () => number | undefined;
  skipped: (version: string) => boolean;
  rememberSkip: (version: string) => void;
  canDownload: (release: GitHubRelease) => Promise<boolean>;
  download: (release: GitHubRelease, onProgress: (progress: UpdateProgress) => void) => Promise<boolean>;
  install: () => void | Promise<void>;
  openRelease: (tag: string) => Promise<void>;
  changed: () => void;
}

export class UpdateController {
  private offer: UpdateOffer | null = null;
  private release: GitHubRelease | null = null;
  private owner: number | undefined;
  private pending: { owner?: number; result: Promise<UpdateCheckResult> } | undefined;
  private opening = false;

  constructor(private readonly options: UpdateControllerOptions) {}

  snapshot(owner: number): UpdateSnapshot {
    return { offer: this.offer, visible: this.owner === owner && this.offer !== null };
  }

  get busy(): boolean {
    return this.offer?.status === "downloading" || this.offer?.status === "installing";
  }

  check(owner?: number): Promise<UpdateCheckResult> {
    if (!this.options.enabled) return Promise.resolve("disabled");
    if (this.busy || this.offer?.status === "downloaded") {
      if (owner !== undefined) {
        this.owner = owner;
        this.options.changed();
      }
      return Promise.resolve("available");
    }
    if (this.pending) {
      if (owner !== undefined) this.pending.owner = owner;
      return this.pending.result;
    }
    const result = this.lookup().finally(() => { this.pending = undefined; });
    this.pending = { owner, result };
    return result;
  }

  private async lookup(): Promise<UpdateCheckResult> {
    try {
      const release = await this.options.lookup();
      const canDownload = release ? await this.options.canDownload(release) : false;
      const owner = this.pending?.owner;
      if (!release || (owner === undefined && this.options.skipped(release.version))) {
        if (owner !== undefined) this.reset();
        return "current";
      }
      if (this.busy || this.offer?.status === "downloaded") return "available";
      if (this.release?.tag !== release.tag || !this.offer) {
        const { version, notes, publishedAt } = release;
        this.offer = {
          release: { version, notes, publishedAt },
          currentVersion: this.options.currentVersion,
          method: canDownload ? "installer" : "browser",
          status: "available",
        };
      }
      this.release = release;
      this.owner = owner ?? this.options.autoOwner();
      this.options.changed();
      return "available";
    } catch {
      return "failed";
    }
  }

  async act(owner: number, version: string, action: UpdateAction): Promise<boolean> {
    if (this.owner !== owner || !this.offer || !this.release || this.release.version !== version) return false;
    const { status, method } = this.offer;
    if (status === "installing") return false;
    if (action === "later") {
      this.owner = undefined;
      this.options.changed();
      return true;
    }
    if (action === "skip" && (status === "available" || status === "error")) {
      try {
        this.options.rememberSkip(this.release.version);
      } catch {
        return false;
      }
      this.reset();
      return true;
    }
    if (action === "open-release" && (method === "browser" || status === "error") && !this.opening) {
      this.opening = true;
      try {
        await this.options.openRelease(this.release.tag);
        return true;
      } catch {
        if (this.offer?.release.version === version && !this.busy) this.set({ status: "error", errorPhase: "browser" });
        return false;
      } finally {
        this.opening = false;
      }
    }
    if (action === "download" && method === "installer" && (status === "available" || status === "error")) {
      return this.download(this.release);
    }
    if (action === "install" && method === "installer" && status === "downloaded") {
      this.set({ status: "installing" });
      try {
        await this.options.install();
        return true;
      } catch {
        this.installFailed();
      }
    }
    return false;
  }

  installFailed(): void {
    if (this.offer?.status === "installing") this.set({ status: "error", errorPhase: "install", method: "browser" });
  }

  reset(): void {
    this.offer = null;
    this.release = null;
    this.owner = undefined;
    this.options.changed();
  }

  private async download(release: GitHubRelease): Promise<boolean> {
    this.set({ status: "downloading", errorPhase: undefined, progress: { percent: 0, bytesPerSecond: 0 } });
    try {
      const ready = await this.options.download(release, progress => {
        if (this.offer?.status === "downloading") this.set({ progress });
      });
      this.set(ready
        ? { status: "downloaded", progress: undefined }
        : { status: "available", method: "browser", progress: undefined });
      return true;
    } catch {
      this.set({ status: "error", errorPhase: "download", progress: undefined });
      return false;
    }
  }

  private set(update: Partial<UpdateOffer>): void {
    if (!this.offer) return;
    this.offer = { ...this.offer, ...update };
    this.options.changed();
  }
}
