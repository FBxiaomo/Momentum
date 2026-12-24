// Offline behavioral smoke. No real profiles, workspace files, or AI service.
import { build } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import electron from "electron";

const root = import.meta.dirname, src = path.resolve(root, "../../app/renderer/src");
const dir = await mkdtemp(path.join(tmpdir(), "momentum-xmo-idle-smoke-"));
try {
  await build({ configFile: false, root, base: "./", publicDir: false, logLevel: "error",
    plugins: [{ name: "xmo-idle-entry", transformIndexHtml: { order: "pre",
      handler: html => html.replace('src="./bench.tsx"', 'src="./xmo-idle-flow.tsx"') } }, react(), tailwindcss()],
    resolve: { alias: { "@": src, "@shared": path.resolve(src, "../../shared") } },
    build: { outDir: dir, emptyOutDir: false },
  });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electron, [path.join(root, "host.cjs"), dir], { env, stdio: "inherit", windowsHide: true });
  process.exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject); child.once("exit", n => resolve(n ?? 1));
  });
} finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
