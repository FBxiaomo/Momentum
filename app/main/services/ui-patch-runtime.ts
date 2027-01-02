import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, ipcMain, session, type WebContents } from "electron";
import { configureUpdateProxy, currentUpdateSource } from "./auto-updater";
import { record } from "./diagnostic-log";
import { UiPatchAssets } from "./ui-patch-assets";
import { uiPatchSource } from "./ui-patch-source";
import { UiPatchStore, type UiPatchBundle } from "./ui-patch-store";

declare const __MOMENTUM_UI_PATCH_KEY__: string;
type Source = Pick<ReturnType<typeof uiPatchSource>, "manifest" | "blob">;
type Health = {
  revision: number;
  waiting: Set<WebContents>;
  navigated: Set<WebContents>;
  timeout: NodeJS.Timeout;
  grace?: NodeJS.Timeout;
  commit?: ReturnType<UiPatchStore["commit"]>;
};
type Preparation = {
  ticket: string;
  waiting: Set<WebContents>;
  finish: (ok: boolean) => void;
};

function warn(error: unknown) {
  record("patch.failed");
  console.warn("[ui-patch]", error instanceof Error ? error.message : "检查界面补丁失败");
}

/** 一个进程只用一个界面版本。所有工作区（包括隐藏窗口）准备好后才同时切换。 */
export class UiPatchRuntime {
  private readonly pages = new Set<WebContents>();
  private readonly deferredRollback = new Set<WebContents>();
  private readonly assets: UiPatchAssets;
  private pending?: UiPatchBundle;
  private health?: Health;
  private preparation?: Preparation;
  private epoch = 0;
  private checking = false;
  private stopped = false;
  private recovering = false;
  private uncommitted = false;
  private nextCheck = 0;

  constructor(
    private readonly entry: string,
    private readonly store: UiPatchStore,
    private readonly source: () => Promise<Source>,
    private readonly busy: () => boolean,
  ) {
    this.assets = new UiPatchAssets(path.dirname(fileURLToPath(entry)), revision => {
      if (this.health?.revision === revision) void this.rollback();
      else record("patch.failed", undefined, revision);
    });
  }

  private trusted(page: WebContents) {
    return this.pages.has(page) && !page.isDestroyed() && page.getURL().split("#")[0] === this.entry;
  }

  async start() {
    const owned = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
      this.trusted(event.sender) && !!event.senderFrame && event.senderFrame === event.sender.mainFrame;
    ipcMain.handle("app:ui-patch-ready", event => {
      if (!owned(event)) return 0;
      const trial = this.health;
      if (trial?.navigated.has(event.sender)) {
        trial.waiting.delete(event.sender);
        this.maybeHealthy(trial);
      }
      return this.assets.revision;
    });
    ipcMain.on("app:ui-patch-prepared", (event, ticket, safe) => {
      const prep = this.preparation;
      if (!prep || ticket !== prep.ticket || !owned(event) || !prep.waiting.delete(event.sender)) return;
      if (safe !== true || !prep.waiting.size) prep.finish(safe === true);
    });
    ipcMain.on("app:diagnostic-fault", (event, kind) => {
      if (this.health && kind === "boundary" && owned(event)) void this.rollback(event.sender);
    });
    try {
      this.assets.use(await this.store.restore());
      // 上次下载时有进行中的对话；本次首屏直接试用本地候选，不依赖网络。
      const staged = await this.store.staged();
      if (staged) {
        await this.store.begin(staged.revision);
        this.assets.use(staged);
        this.uncommitted = true;
      }
    }
    catch (error) { warn(error); }
    const first = setTimeout(() => this.check(), 20_000).unref();
    const timer = setInterval(() => this.check(false), 30_000).unref();
    app.once("before-quit", () => {
      this.stopped = true;
      clearTimeout(first);
      clearInterval(timer);
      this.preparation?.finish(false);
      this.clearHealth();
    });
  }

  track(page: WebContents) {
    this.pages.add(page);
    const changed = () => { this.epoch++; };
    changed();
    if (this.assets.revision && !this.health && this.pages.size === 1) this.monitor();
    this.waitForPaint(page);
    page.on("before-input-event", changed);
    page.on("before-mouse-event", (_event, input) => {
      if (input.type !== "mouseMove" && input.type !== "mouseEnter" && input.type !== "mouseLeave") changed();
    });
    page.on("did-navigate-in-page", changed);
    page.on("did-navigate", () => {
      changed();
      this.deferredRollback.delete(page);
      const trial = this.health;
      if (trial && this.trusted(page)) {
        trial.navigated.add(page);
        this.waitForPaint(page);
      }
    });
    page.on("did-fail-load", (_event, code, _description, _url, main) => {
      if (main && code !== -3 && this.health) void this.rollback(page);
    });
    page.on("render-process-gone", () => {
      this.deferredRollback.delete(page);
      if (this.health) void this.rollback(page);
    });
    page.once("destroyed", () => {
      changed();
      this.pages.delete(page);
      this.deferredRollback.delete(page);
      this.preparation?.finish(false);
      const trial = this.health;
      if (trial) {
        trial.waiting.delete(page);
        trial.navigated.delete(page);
        if (this.pages.size > this.deferredRollback.size) this.maybeHealthy(trial);
        else this.clearHealth();
      }
    });
  }

  /** 手动检查与后台轮询合并；有待应用补丁时只重试空闲检查。 */
  async check(manual = true) {
    if (this.stopped || this.checking || this.health || this.recovering || !this.pages.size) return;
    this.checking = true;
    try {
      if (this.deferredRollback.size) {
        await this.apply();
        return;
      }
      if (manual || Date.now() >= this.nextCheck) {
        this.nextCheck = Date.now() + 60 * 60_000;
        try {
          const source = await this.source();
          const manifest = await source.manifest();
          if (manifest) {
            const staged = await this.store.stage(manifest, source.blob);
            if (staged) {
              this.pending = staged;
              record("patch.staged", undefined, staged.revision);
            }
          }
        } catch (error) {
          this.nextCheck = Date.now() + 5 * 60_000;
          warn(error);
        }
      }
      if (this.pending && !this.stopped && !this.busy()) await this.apply(this.pending);
    } catch (error) { warn(error); }
    finally { this.checking = false; }
  }

  private async apply(bundle?: UiPatchBundle) {
    const started = Date.now();
    const epoch = this.epoch;
    const pages = [...(bundle ? this.pages : this.deferredRollback)];
    const idle = () => !this.stopped && Date.now() - started < 5_000 && this.epoch === epoch && !this.busy() && pages.length > 0 &&
      pages.every(page => this.trusted(page) && !page.isLoadingMainFrame() && !page.isCrashed());
    if (!idle()) return;
    const prepared = await new Promise<boolean>(resolve => {
      const ticket = randomUUID();
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        this.preparation = undefined;
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 4_000);
      this.preparation = { ticket, waiting: new Set(pages), finish };
      try { for (const page of pages) page.send("app:ui-patch-prepare", ticket); }
      catch { finish(false); }
    });
    if (!prepared || !idle()) return;
    if (!bundle) {
      for (const page of pages) page.reloadIgnoringCache();
      return;
    }
    await this.store.begin(bundle.revision);
    // 落盘期间若用户重新输入、切换路由或有手机发起任务，留待下次。
    if (!idle()) return this.store.cancel(bundle.revision);
    try {
      this.assets.use(bundle);
      this.pending = undefined;
      this.uncommitted = true;
      this.monitor();
      for (const page of pages) page.reloadIgnoringCache();
    } catch (error) {
      if (this.health) await this.rollback();
      else await this.store.cancel(bundle.revision);
      throw error;
    }
  }

  private monitor() {
    this.health = {
      revision: this.assets.revision, waiting: new Set([...this.pages].filter(page => !this.deferredRollback.has(page))), navigated: new Set(),
      timeout: setTimeout(() => void this.rollback(), 20_000).unref(),
    };
  }

  private waitForPaint(page: WebContents) {
    const trial = this.health;
    if (!trial) return;
    // 新窗口和再次导航都要重新观察完整的首屏宽限期。
    if (trial.commit && this.uncommitted) this.store.interruptCommit();
    clearTimeout(trial.grace);
    trial.grace = undefined;
    trial.waiting.add(page);
  }

  private maybeHealthy(trial: Health) {
    if (trial.waiting.size || !trial.navigated.size || trial.grace) return;
    const grace = setTimeout(async () => {
      if (trial !== this.health || trial.grace !== grace) return;
      try {
        // 提交要逐项复验磁盘资源。期间若加入窗口，继续监视它，避免重复提交。
        if (this.uncommitted) {
          trial.commit ??= this.store.commit(trial.revision);
          const pending = trial.commit;
          if (await pending === false) {
            if (trial.commit === pending) trial.commit = undefined;
            if (trial === this.health && trial.grace === grace) {
              trial.grace = undefined;
              this.maybeHealthy(trial);
            }
            return;
          }
        }
        if (trial !== this.health) return;
        this.uncommitted = false;
        if (trial.grace !== grace || trial.waiting.size || !trial.navigated.size) return;
        this.clearHealth();
        record("patch.active", undefined, trial.revision);
      } catch (error) {
        warn(error);
        if (trial === this.health) await this.rollback();
      }
    }, 1_500).unref();
    trial.grace = grace;
  }

  private clearHealth() {
    if (this.health?.commit && this.uncommitted) this.store.interruptCommit();
    clearTimeout(this.health?.timeout);
    clearTimeout(this.health?.grace);
    this.health = undefined;
  }

  private async rollback(failedPage?: WebContents) {
    const trial = this.health;
    if (!trial || this.stopped) return;
    this.clearHealth();
    this.recovering = true;
    this.uncommitted = false;
    record("patch.rollback", undefined, trial.revision);
    try {
      await this.store.reject(trial.revision);
      this.assets.use(await this.store.restore());
    } catch (error) {
      warn(error);
      this.assets.use(null);
    } finally {
      this.recovering = false;
    }
    if (this.stopped) return;
    // 另一窗口可能已开始编辑。只立即重载启动失败的窗口，已就绪窗口重新走空闲确认。
    for (const page of trial.navigated) {
      if (page !== failedPage && !trial.waiting.has(page) && !page.isDestroyed() && !page.isCrashed()) {
        this.deferredRollback.add(page);
      }
    }
    if (this.assets.revision && this.pages.size > this.deferredRollback.size) this.monitor();
    for (const page of this.pages) {
      if (page.isDestroyed() || this.deferredRollback.has(page)) continue;
      if (this.trusted(page) && !page.isCrashed()) page.reloadIgnoringCache();
      else void page.loadURL(this.entry + new URL(page.getURL() || this.entry).hash).catch(warn);
    }
  }
}

export async function startUiPatches(entry: string, busy: () => boolean) {
  const key = typeof __MOMENTUM_UI_PATCH_KEY__ === "string" ? __MOMENTUM_UI_PATCH_KEY__ : "";
  if (!app.isPackaged || !key) {
    ipcMain.handle("app:ui-patch-ready", () => 0);
    return;
  }
  const version = app.getVersion();
  const store = new UiPatchStore({
    dir: path.join(app.getPath("userData"), "ui-patches"), builtinDir: path.dirname(fileURLToPath(entry)),
    baseVersion: version, channel: version.includes("-rc.") ? "rc" : "stable", publicKey: key,
  });
  const host = new UiPatchRuntime(entry, store, async () => {
    const client = session.fromPartition("momentum-ui-patches", { cache: false });
    await configureUpdateProxy(client);
    return uiPatchSource(version, currentUpdateSource(), (url, init) => client.fetch(url, init));
  }, busy);
  await host.start();
  return host;
}
