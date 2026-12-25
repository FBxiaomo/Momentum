// Offline-only renderer QA. Reuse installed deps, never talk to the user's settings or agent backend.
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

import { mkdtemp, mkdir, rm, realpath } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
const root = path.resolve(import.meta.dirname, "../..");
const output = process.argv[2] ? path.resolve(process.argv[2]) : await mkdtemp(path.join(os.tmpdir(), "momentum-settings-evidence-"));
await mkdir(output, { recursive: true });
const temp = await mkdtemp(path.join(os.tmpdir(), "momentum-settings-runtime-"));
let server;
try {
  server = await createServer({ root, configFile: false, cacheDir: path.join(temp, "vite"), publicDir: false,
    plugins: [react(), tailwindcss()], logLevel: "warn", define: { __MOMENTUM_LITE__: "true" },
    resolve: { alias: { "@": path.join(root, "app/renderer/src"), "@shared": path.join(root, "app/shared") } },
    optimizeDeps: { entries: ["scripts/settings-qa/index.html"], include: ["react", "react-dom/client", "react-i18next", "i18next", "zustand", "react-router-dom", "marked"] },
    server: { host: "127.0.0.1", port: 0, hmr: false, fs: { allow: [root, await realpath(path.join(root, "node_modules/misans-vf-4web/dist"))] } }
  });
  await server.listen();
  console.log("Vite ready, opening isolated browser");
  const url = "http://127.0.0.1:" + server.httpServer.address().port + "/scripts/settings-qa/index.html";
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, [path.join(import.meta.dirname, "host.cjs"), url, temp, output], { stdio: "inherit", env, windowsHide: true });
  const timer = setTimeout(() => child.kill(), 110000);
  try { process.exitCode = await new Promise((res, rej) => { child.once("error", rej); child.once("exit", (n, signal) => {console.log("Browser fixture exited", n, signal); res(n ?? 1);}); }); }
  finally { clearTimeout(timer); }
} finally {
  await server?.close(); await rm(temp, { recursive: true, force: true, maxRetries: 4 });
}
