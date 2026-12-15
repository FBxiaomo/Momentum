import { execFileSync, execSync } from "node:child_process";
import { parentPort, workerData } from "node:worker_threads";
import { machineSnapshot } from "./memory-source";
import { collectEvidence } from "./project-evidence";
import type { ProbeRequest } from "./send-probes";

// Short-lived worker. Slow tools and non-Git directory walks must not stall
// either Electron's event loop or the SQLite worker handling other sessions.
const request = workerData as ProbeRequest;
const options = { encoding: "utf8", timeout: 3000, windowsHide: true } as const;
function read(run: () => string): string | null {
  try { return run().trim(); } catch { return null; }
}

if (request.kind === "machine") {
  const result = machineSnapshot({
    platform: process.platform, arch: process.arch, env: process.env,
    run: command => read(() => execSync(command, { ...options, stdio: ["ignore", "pipe", "ignore"] })),
  }, { at: 0 });
  parentPort!.postMessage(result.snapshot);
} else {
  parentPort!.postMessage(collectEvidence(request.projectPath, {
    runGit: args => read(() => execFileSync("git", args, { ...options, stdio: ["ignore", "pipe", "ignore"], cwd: request.projectPath })),
  }));
}
