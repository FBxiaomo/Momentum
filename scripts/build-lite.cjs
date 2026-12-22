const { spawnSync } = require("node:child_process");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const commands = [
  ["node_modules/vite/bin/vite.js", "build", "--config", "app/renderer/vite.config.ts", "--mode", "lite"],
  ["scripts/build.cjs", "main"],
  ["scripts/build.cjs", "preload"],
  ["node_modules/electron-builder/out/cli/cli.js", "--config", "scripts/electron-builder-lite.cjs", "--publish", "never", ...process.argv.slice(2)],
];

for (const args of commands) {
  const result = spawnSync(process.execPath, args, {
    cwd: root, stdio: "inherit", env: { ...process.env, MOMENTUM_EDITION: "lite" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
