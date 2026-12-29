import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import { IS_LITE } from "../../shared/edition";
import { liteWindowsInstalled, liteWindowsRoot } from "./lite-windows-paths";
import { getResourcesDir } from "../utils/paths";
import { mergeWindowsPath, normalizeWindowsPath } from "./permission/env-sanitizer";
import { cachedNodePaths, ensureNodeRuntime, findSystemNodeExecutable, resolveNodeRuntime } from "./windows-node-runtime";
import { ensureWindowsRuntime } from "./windows-runtime";
import type { ExecutionContext } from "./permission/execution-context";

export interface ResolvedWindowsToolchain {
  /** Root directory kept for legacy single-root consumers (managed node or legacy bundled toolchain). */
  root: string;
  node: string;
  npm: string;
  npmCli: string;
  /** Absolute path to git.exe, or empty string when no Git is installed yet. */
  git: string;
  pathEntries: string[];
  /** Directories granted read-only in MXC (Git install root, Node dir, managed roots). */
  readRoots?: string[];
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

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

function bundledToolchainRoot(workspaceRealPath?: string): string | undefined {
  if (process.platform !== "win32" || !app) return undefined;
  if (IS_LITE && !liteWindowsInstalled()) return undefined;
  const root = IS_LITE ? path.join(liteWindowsRoot(), "windows-toolchain")
    : app.isPackaged ? path.join(getResourcesDir(), "windows-toolchain")
    : path.resolve(getResourcesDir(), "..", "temp", "runtime-resources", "windows", process.arch, "toolchain");
  const tools = windowsToolchainAt(root);
  if (!fs.existsSync(tools.node) || !fs.existsSync(tools.git)) return undefined;
  if (!app.isPackaged) {
    // A beforePack build inside the writable project cannot be a trusted tool root.
    if (!fs.existsSync(path.join(root, "manifest.json"))) return undefined;
    if (workspaceRealPath) {
      try {
        if (isInside(fs.realpathSync.native(workspaceRealPath), fs.realpathSync.native(root))) return undefined;
      } catch { return undefined; }
    }
  }
  return root;
}

function gitFromPaths(envPath: string | undefined): string | undefined {
  for (const entry of (envPath ?? "").split(";")) {
    const dir = entry.trim().replace(/^"|"$/g, "");
    if (!/^[a-z]:[\\/]/i.test(dir)) continue;
    const base = path.basename(dir).toLowerCase();
    if (base === "cmd" || base === "bin") {
      const candidate = path.join(dir, "git.exe");
      try { if (fs.statSync(candidate).isFile()) return candidate; } catch { /* next */ }
    }
  }
  return undefined;
}

/**
 * Non-blocking toolchain resolution used by hot command paths.
 * Prefers legacy bundled toolchain, then system node/git, then verified managed node.
 * Never downloads here (downloads happen via ensureWindowsToolsBackground).
 */
export function bundledWindowsToolchain(workspaceRealPath?: string, env: NodeJS.ProcessEnv = process.env): ResolvedWindowsToolchain | undefined {
  if (process.platform !== "win32") return undefined;
  const bundledRoot = bundledToolchainRoot(workspaceRealPath);
  if (bundledRoot) {
    const bundled = windowsToolchainAt(bundledRoot);
    return { ...bundled, readRoots: [bundledRoot] };
  }
  const managedNode = cachedNodePaths();
  const nodeDir = managedNode ? path.dirname(managedNode.node) : undefined;
  const systemNode = nodeDir ? undefined : findSystemNodeExecutable(env);
  const resolvedNodeDir = nodeDir ?? (systemNode ? path.dirname(systemNode) : undefined);

  const gitExe = gitFromPaths(env.PATH ?? env.Path);
  const gitCmdDir = gitExe ? path.dirname(gitExe) : undefined;
  const gitRoot = gitCmdDir && /^(cmd|bin)$/i.test(path.basename(gitCmdDir)) ? path.dirname(gitCmdDir) : gitCmdDir;

  if (!resolvedNodeDir && !gitExe) return undefined;
  const primaryRoot = resolvedNodeDir ?? gitRoot ?? path.dirname(gitExe!);
  return {
    root: primaryRoot,
    node: resolvedNodeDir ? path.join(resolvedNodeDir, "node.exe") : "",
    npm: resolvedNodeDir ? path.join(resolvedNodeDir, "npm.cmd") : "",
    npmCli: resolvedNodeDir ? path.join(resolvedNodeDir, "node_modules", "npm", "bin", "npm-cli.js") : "",
    git: gitExe ?? "",
    pathEntries: [...(resolvedNodeDir ? [resolvedNodeDir] : []), ...(gitCmdDir ? [gitCmdDir] : [])],
    readRoots: [...(gitRoot ? [gitRoot] : []), ...(resolvedNodeDir ? [resolvedNodeDir] : [])],
  };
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

/** Async resolution that downloads managed Node if neither system nor managed Node is ready. */
export async function ensureNodeForWorkspace(): Promise<void> {
  if (process.platform !== "win32") return;
  if (bundledToolchainRoot()) return; // Legacy full bundle / dev staged toolchain already present.
  await resolveNodeRuntime();
}

/**
 * Ensure the tools inside an MXC standard-mode command are present and granted read-only.
 * Reuses system tools already in PATH; downloads Portable Git / managed Node only when missing.
 */
let lastGitPrepareFailure = 0;
let lastNodePrepareFailure = 0;
const PREPARE_RETRY_BACKOFF_MS = 10 * 60_000;

export async function ensureMxcWindowsTools(context: ExecutionContext, signal?: AbortSignal): Promise<ExecutionContext> {
  if (process.platform !== "win32") return context;
  signal?.throwIfAborted();
  const env = { ...context.environment };
  const pathEntries = (env.PATH ?? "").split(";").map(s => s.trim()).filter(Boolean);
  const hasGit = pathEntries.some(dir => { try { return fs.statSync(path.join(dir, "git.exe")).isFile(); } catch { return false; } });
  const hasNode = pathEntries.some(dir => { try { return fs.statSync(path.join(dir, "node.exe")).isFile(); } catch { return false; } });
  const readRoots = [...(context.windowsToolchainRoots ?? [])];
  const prepend: string[] = [];

  if (!hasGit && Date.now() - lastGitPrepareFailure > PREPARE_RETRY_BACKOFF_MS) {
    try {
      const gitPaths = await ensureWindowsRuntime({ signal });
      const cmdDir = path.join(gitPaths.root, "cmd");
      if (!pathEntries.some(d => d.toLowerCase() === cmdDir.toLowerCase())) prepend.push(cmdDir);
      readRoots.push(gitPaths.root);
      lastGitPrepareFailure = 0;
    } catch (error) {
      if (!signal?.aborted) lastGitPrepareFailure = Date.now();
      console.warn("[windows-toolchain] 无法准备 Git，继续执行命令:", error instanceof Error ? error.message : error);
    }
  }
  if (!hasNode && Date.now() - lastNodePrepareFailure > PREPARE_RETRY_BACKOFF_MS) {
    try {
      const nodePaths = await ensureNodeRuntime({ signal });
      const nodeDir = path.dirname(nodePaths.node);
      if (!pathEntries.some(d => d.toLowerCase() === nodeDir.toLowerCase()) && !prepend.some(d => d.toLowerCase() === nodeDir.toLowerCase())) prepend.push(nodeDir);
      readRoots.push(nodeDir);
      lastNodePrepareFailure = 0;
    } catch (error) {
      if (!signal?.aborted) lastNodePrepareFailure = Date.now();
      console.warn("[windows-toolchain] 无法准备 Node，继续执行命令:", error instanceof Error ? error.message : error);
    }
  }
  if (prepend.length) env.PATH = [...prepend, env.PATH].filter(Boolean).join(";");
  // If a managed Git root is now in PATH, make sure the whole install root (ucrt64 etc.) is readable.
  const gitInstallRoot = (env.PATH ?? "").split(";").find(dir => /[\\/]cmd$/i.test(dir) && fs.existsSync(path.join(dir, "git.exe")));
  if (gitInstallRoot) readRoots.push(path.dirname(gitInstallRoot));
  return { ...context, environment: env, windowsToolchainRoots: [...new Set(readRoots)] };
}
