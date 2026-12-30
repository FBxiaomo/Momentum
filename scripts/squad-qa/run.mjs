// 隔离构建真实群聊组件，不启动工作台，也不读取本机的模型或项目设置。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import { build } from "vite";
import electron from "electron";
import { buildSync } from "esbuild";
import { mainOptions, preloadOptions } from "../build.cjs";

const here = import.meta.dirname;
const root = path.resolve(here, "../..");
const parent = path.join(root, "temp", "screenshots");
fs.mkdirSync(parent, { recursive: true });
const dir = fs.mkdtempSync(path.join(parent, "squad-"));
console.log("Artifacts", dir);
await build({
  configFile: false, root, logLevel: "warn", base: "./", plugins: [react(), tailwind()],
  resolve: { alias: { "@": path.join(root, "app/renderer/src"), "@shared": path.join(root, "app/shared") } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: dir, emptyOutDir: false, reportCompressedSize: false, minify: false,
    lib: { entry: path.join(here, "fixture.tsx"), name: "SquadFixture", formats: ["iife"],
      fileName: () => "preview.js", cssFileName: "preview" },
  },
});
fs.writeFileSync(path.join(dir, "index.html"), '<!doctype html><html data-platform="win32" data-theme="light" lang="zh-CN">' +
  '<head><meta charset="utf-8"><link rel="stylesheet" href="preview.css"></head>' +
  '<body><div id="root"></div><script src="preview.js"></script></body></html>');
const home = path.join(dir, "test-home");
const env = { ...process.env, MOMENTUM_HOME: home, PI_CODING_AGENT_DIR: path.join(home, "agent"), PI_OFFLINE: "1" };
delete env.ELECTRON_RUN_AS_NODE;
let host = path.join(here, "host.cjs");
if (process.argv.includes("--integration")) {
  host = path.join(dir, "integration.cjs");
  buildSync(mainOptions({ entryPoints: [path.join(here, "integration.ts")], outfile: host }));
  buildSync({ ...preloadOptions(), outfile: path.join(dir, "preload.cjs") });
}
const result = spawnSync(electron, [host, dir], { stdio: "inherit", env, windowsHide: true, timeout: 90000 });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
