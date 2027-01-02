import type { UpdateAction, UpdateCheckResult, UpdateOffer, UpdateProgress, UpdateSnapshot } from "../../shared/app-update";
import type { GitHubRelease } from "./github-releases";

interface UpdateControllerOptions {
  enabled: boolean;
  currentVersion: string;
  lookup: () => Promise<GitHubRelease | null>;
  autoOwner: () => number | undefined;
  skipped: (version: string) => boolean;
  rememberSkip: (version: string) => void;
  download: (release: GitHubRelease, onProgress: (progress: UpdateProgress) => void, signal: AbortSignal) => Promise<void>;
  install: () => Promise<boolean>;
  changed: () => void;
}

export class UpdateController {
  private offer: UpdateOffer | null = null;
  private release: GitHubRelease | null = null;
  private owner: number | undefined;
  private pending: { owner?: number; result: Promise<UpdateCheckResult> } | undefined;
  private downloadAbort: AbortController | undefined;
  private downloadSeq = 0;
  private installing = false;

  constructor(private readonly options: UpdateControllerOptions) {}

  snapshot(owner: number): UpdateSnapshot {
    return { offer: this.offer, visible: this.owner === owner && this.offer !== null };
  }

  get checking(): boolean {
    return !!this.pending;
  }

  get busy(): boolean {
    return this.installing || this.offer?.status === "downloading";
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
      const owner = this.pending?.owner;
      if (!release || (owner === undefined && this.options.skipped(release.version))) {
        if (owner !== undefined) this.reset();
        return "current";
      }
      if (this.busy || this.offer?.status === "downloaded") return "available";
      const newOffer = this.release?.tag !== release.tag || !this.offer;
      if (newOffer || owner !== undefined) {
        const { version, notes, publishedAt } = release;
        this.offer = {
          release: { version, notes, publishedAt },
          currentVersion: this.options.currentVersion,
          status: "available",
        };
      }
      this.release = release;
      this.owner = this.pending?.owner ?? this.options.autoOwner();
      if (newOffer || owner !== undefined) void this.download(release);
      else this.options.changed();
      return "available";
    } catch {
      return "failed";
    }
  }

  async act(owner: number, version: string, action: UpdateAction): Promise<boolean> {
    if (this.installing || this.owner !== owner || !this.offer || !this.release || this.release.version !== version) return false;
    const { status } = this.offer;
    if (action === "later") {
      this.owner = undefined;
      this.options.changed();
      return true;
    }
    if (action === "skip" && status !== "downloading") {
      try {
        this.options.rememberSkip(this.release.version);
      } catch {
        return false;
      }
      this.reset();
      return true;
    }
    if (action === "install" && status === "downloaded") {
      this.installing = true;
      try {
        if (!await this.options.install()) {
          this.set({ status: "error" });
          return false;
        }
        this.owner = undefined;
        this.options.changed();
        return true;
      } finally {
        this.installing = false;
      }
    }
    if (action === "cancel" && status === "downloading") {
      this.cancelDownload();
      return true;
    }
    if (action === "download" && (status === "error" || status === "available")) {
      void this.download(this.release);
      return true;
    }
    return false;
  }

  cancelDownload(): void {
    this.downloadAbort?.abort();
    this.downloadAbort = undefined;
    this.downloadSeq++;
    if (this.offer?.status === "downloading") this.set({ status: "available", progress: undefined });
  }

  reset(): void {
    this.downloadAbort?.abort();
    this.downloadAbort = undefined;
    this.downloadSeq++;
    this.offer = null;
    this.release = null;
    this.owner = undefined;
    this.options.changed();
  }

  private async download(release: GitHubRelease): Promise<void> {
    const seq = ++this.downloadSeq;
    const abort = new AbortController();
    this.downloadAbort = abort;
    this.set({ status: "downloading", progress: { percent: 0, bytesPerSecond: 0 } });
    try {
      await this.options.download(release, progress => {
        if (seq === this.downloadSeq && this.offer?.status === "downloading") this.set({ progress });
      }, abort.signal);
      if (seq !== this.downloadSeq || abort.signal.aborted) return;
      this.set({ status: "downloaded", progress: undefined });
    } catch {
      if (seq !== this.downloadSeq || abort.signal.aborted) return;
      this.set({ status: "error", progress: undefined });
    } finally {
      if (this.downloadAbort === abort) this.downloadAbort = undefined;
    }
  }

  private set(update: Partial<UpdateOffer>): void {
    if (!this.offer) return;
    this.offer = { ...this.offer, ...update };
    this.options.changed();
  }
}
