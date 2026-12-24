// node scripts/chat-bench/run.mjs [rows] — local renderer only, no provider or workspace access.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import electron from "electron";

const root = import.meta.dirname;
const src = path.resolve(root, "../../app/renderer/src");
const dir = await mkdtemp(path.join(tmpdir(), "momentum-bench-"));
const scenario = process.argv[3] ?? "stream";
if (!["stream", "tools", "cadence"].includes(scenario)) throw Error("Use stream, tools or cadence");
const rows = Number(process.argv[2] ?? 2000);
if (!Number.isInteger(rows) || rows < 10 || rows > 50000 || rows % 2) throw Error("Use an even row count (10 to 50000)");
try {
  await build({ configFile: false, root, base: "./", publicDir: false, logLevel: "error",
    define: { BENCH_ROWS: String(rows), BENCH_SCENARIO: JSON.stringify(scenario) },
    plugins: [react(), tailwindcss()],
    resolve: { alias: { "@": src, "@shared": path.join(src, "../../shared") } },
    build: { outDir: dir, emptyOutDir: false },
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const proc = spawn(electron, [path.join(root, "host.cjs"), dir], { env, stdio: "inherit", windowsHide: true });
  process.exitCode = await new Promise((resolve, reject) => {
    proc.once("error", reject);
    proc.once("exit", code => resolve(code ?? 1));
  });
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
