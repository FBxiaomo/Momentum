import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { IS_LITE } from "../../shared/edition";
import { liteWindowsInstalled, liteWindowsRoot } from "./lite-windows-paths";
import { getResourcesDir } from "../utils/paths";
import { mergeWindowsPath, normalizeWindowsPath } from "./permission/env-sanitizer";

export function windowsToolchainAt(root: string) {
  const nodeDir = path.join(root, "node");
  const gitDir = path.join(root, "git", "cmd");
  return {
    root,
    node: path.join(nodeDir, "node.exe"),
    npm: path.join(nodeDir, "npm.cmd"),
    npmCli: path.join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"),
    git: path.join(gitDir, "git.exe"),
    pathEntries: [nodeDir, gitDir],
  };
}

export function bundledWindowsToolchain(workspaceRealPath?: string): ReturnType<typeof windowsToolchainAt> | undefined {
  if (process.platform !== "win32" || !app) return undefined;
  if (IS_LITE && !liteWindowsInstalled()) return undefined;
  const root = IS_LITE ? path.join(liteWindowsRoot(), "windows-toolchain")
    : app.isPackaged ? path.join(getResourcesDir(), "windows-toolchain")
    : path.resolve(getResourcesDir(), "..", "temp", "runtime-resources", "windows", process.arch, "toolchain");
  if (!app.isPackaged) {
    // A beforePack build inside the writable project cannot be a trusted tool root.
    // Use the same host PATH as a clean checkout. Keep packaged overlap checks intact.
    if (!fs.existsSync(path.join(root, "manifest.json"))) return undefined;
    if (workspaceRealPath) {
      const relative = path.relative(workspaceRealPath, fs.realpathSync.native(root));
      if (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep)) return undefined;
    }
  }
  return windowsToolchainAt(root);
}

export function windowsToolchainEnvironment(env: NodeJS.ProcessEnv, tools = bundledWindowsToolchain()): NodeJS.ProcessEnv {
  const result = normalizeWindowsPath(env);
  if (tools) {
    for (const name of Object.keys(result)) {
      if (name.toUpperCase() === "GIT_EXEC_PATH") delete result[name];
    }
  }
  result.PATH = mergeWindowsPath(...(tools?.pathEntries ?? []), result.PATH);
  return result;
}
