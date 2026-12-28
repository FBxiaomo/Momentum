import { app, dialog, ipcMain, shell } from "electron";
import { promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { DiagnosticExport, UpdatePreferences } from "../../shared/app-update";
import { IS_LITE } from "../../shared/edition";
import { currentLog, record, startLog, traceFor } from "./diagnostic-log";
export { record };
declare const __MOMENTUM_COMMIT__: string;

let prefs: () => UpdatePreferences | undefined = () => undefined;
let lastExport: string | undefined;
let marker: string;
export function bootDiagnostics(home: string) {
  const log = startLog(path.join(home, "logs", "diagnostics"));
  marker = path.join(log.dir, "running");
  record("startup");
  void (async () => {
    await log.flush();
    if (await fs.stat(marker).catch(() => undefined)) record("previous.incomplete");
    await fs.writeFile(marker, "", { flag: "a", mode: 0o600 });
  })().catch(() => record("storage.failed"));
  let sampled = 0, lastTick = performance.now();
  const tick = () => {
    const now = Date.now();
    const elapsed = performance.now() - lastTick;
    lastTick = performance.now();
    if (elapsed > 2750) record("loop.delayMs", undefined, Math.round(elapsed - 2500));
    if (now - sampled >= (log.until > now ? 5000 : 60000)) {
      record("sample", undefined, Math.round(process.memoryUsage.rss() / 1048576));
      try {
        const metrics = app.getAppMetrics();
        record("app.workingSetMiB", undefined, Math.round(metrics.reduce((n, p) => n + p.memory.workingSetSize, 0) / 1024));
        record("app.cpuPercent", undefined, Math.round(metrics.reduce((n, p) => n + p.cpu.percentCPUUsage, 0)));
      } catch { /* Process metrics may be unavailable during shutdown. */ }
      sampled = now;
    }
    void log.flush();
  };
  setInterval(tick, 2500).unref();
  app.on("child-process-gone", (_, details) => record("child.gone", undefined, details.exitCode));
}
export async function closeDiagnostics() {
  record("quit");
  await currentLog()?.flush();
  if (marker) await fs.unlink(marker).catch(() => {});
}

export async function saveDiagnostics(hours = 24, note?: string) {
  const log = currentLog();
  if (!log || log.exporting) throw new Error("Diagnostics unavailable");
  log.exporting = true;
  try {
    const id = randomUUID().slice(0, 8);
    const result = await dialog.showSaveDialog({
      defaultPath: path.join(app.getPath("downloads"), "Momentum-Diagnostics-" + new Date().toISOString().slice(0, 10) + "-" + id + ".zip"),
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
    if (result.canceled || !result.filePath) return null;
    if (path.extname(result.filePath).toLowerCase() !== ".zip") throw new Error("Expected ZIP");
    record("diagnostic.marker");
    await log.flush();
    const environment = {
      id, version: app.getVersion(), lite: IS_LITE, commit: typeof __MOMENTUM_COMMIT__ === "string" ? __MOMENTUM_COMMIT__ : "unknown",
      platform: process.platform, arch: process.arch, release: os.release(), electron: process.versions.electron,
      totalMiB: Math.round(os.totalmem() / 1048576), freeMiB: Math.round(os.freemem() / 1048576),
      uptimeSeconds: Math.round(process.uptime()), update: prefs(), verbose: log.until > Date.now(),
    };
    const exported = await new Promise<DiagnosticExport>((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, "diagnostic-worker.cjs"), {
        workerData: { dir: log.dir, file: result.filePath, hours: [0.5, 24, 168].includes(hours) ? hours : 24,
          note: typeof note === "string" ? note.slice(0, 400) : "", environment },
        resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 4 },
      });
      worker.once("error", reject);
      worker.once("message", resolve);
      worker.once("exit", () => reject(new Error("Diagnostic export stopped")));
    });
    lastExport = result.filePath;
    return exported;
  } finally { log.exporting = false; }
}
export function registerDiagnostics(owned: (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => boolean,
  preferences: () => UpdatePreferences) {
  prefs = preferences;
  ipcMain.on("app:diagnostic-fault", (event, kind, stack) => {
    if (!owned(event)) return;
    if (kind === "error" || kind === "boundary" || kind === "rejection") record(kind, undefined, event.sender.id, stack);
    if (kind === "navigation") record(kind, undefined, event.sender.id);
    if (kind === "stream.received" || kind === "stream.frame") record(kind, traceFor(stack)?.trace, event.sender.id);
  });
  ipcMain.handle("app:diagnostics", async (event, action) => {
    const log = currentLog();
    if (!owned(event) || !log || log.exporting) throw new Error("Diagnostics unavailable");
    if (action === "clear") {
      log.exporting = true;
      try { await log.clear(); } finally { log.exporting = false; }
    }
    if (action === "verbose" || action === "normal") {
      log.until = action === "verbose" ? Date.now() + 900000 : 0;
      record(action);
    }
    let bytes = 0;
    for (const file of await log.files()) bytes += (await fs.stat(file).catch(() => undefined))?.size || 0;
    return { bytes, until: log.until };
  });
  ipcMain.handle("app:export-logs", (event, hours, note) => owned(event) ? saveDiagnostics(hours, note) : null);
  ipcMain.handle("app:reveal-logs", event => {
    if (owned(event) && lastExport) shell.showItemInFolder(lastExport);
  });
}
