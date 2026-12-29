import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildExecutionPolicy, canonicalPolicyPath, isWithin } from "../permission/access-policy";
import gitManifest from "../../../shared/windows-runtime.json";
import toolchain from "../../../shared/windows-toolchain.json";
import { emHome } from "../../utils/paths";
import { ensureDevelopmentRuntime } from "../permission/development-runtime";
import { normalizeWindowsPath } from "../permission/env-sanitizer";
import type { ExecutionContext } from "../permission/execution-context";

import { powerShellArgs, structuredWindowsCommand, systemPowerShell, windowsCommandLine } from "./windows-command";

export type WindowsInvocation = { shell: "powershell" | "cmd"; command: string } | { argv: [string, ...string[]] };
export interface WindowsMxcPreparation {
  context: ExecutionContext;
  target: WindowsInvocation;
  env: NodeJS.ProcessEnv;
  cwd: string;
}

export function windowsDenyPath(file: string, cwd: string): string {
  let target = canonicalPolicyPath(file, cwd);
  // PSEC accepts a missing leaf, but rejects a rule if its parent is missing.
  // Deny the first missing ancestor so creating the protected subtree is also denied.
  for (let parent = path.win32.dirname(target); parent !== target; parent = path.win32.dirname(target)) {
    if (fs.statSync(parent, { throwIfNoEntry: false })?.isDirectory()) return target;
    target = parent;
  }
  return target;
}

const REQUIRED_WINDOWS_ENV = new Set([
  "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "PATH", "PATHEXT", "COMSPEC", "OS", "PROCESSOR_ARCHITECTURE",
  "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "PROGRAMDATA",
  "CI", "LANG", "LC_ALL", "TERM", "PORT",
]);

function environmentFor(context: ExecutionContext, source: NodeJS.ProcessEnv): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [key, value] of Object.entries(normalizeWindowsPath(source))) {
    if (value === undefined) continue;
    if (REQUIRED_WINDOWS_ENV.has(key.toUpperCase())
      || (path.win32.isAbsolute(value) && isWithin(context.runtimeRoot, value))
      || (key === "MAVEN_OPTS" && value.endsWith(path.join(context.runtimeRoot, "cache", "maven")) && value.startsWith("-Dmaven.repo.local="))) {
      environment[key.toUpperCase()] = value;
    }
  }
  // npm enables Node's compile cache on startup. Under MXC this can hang
  // before the CLI runs, even for --version. Leave the host environment untouched.
  environment.NODE_DISABLE_COMPILE_CACHE = "1";
  return environment;
}

function dirIfPresent(candidate: string | undefined, cwd: string): string | undefined {
  if (!candidate || !path.win32.isAbsolute(candidate)) return undefined;
  const dir = canonicalPolicyPath(candidate, cwd);
  try { return fs.statSync(dir).isDirectory() ? dir : undefined; } catch { return undefined; }
}

function ancestorsOf(target: string): string[] {
  const result: string[] = [];
  for (let child = target, dir = path.win32.dirname(child); child !== dir; child = dir, dir = path.win32.dirname(dir)) {
    result.push(dir);
  }
  return result;
}

export function prepareWindowsMxcPolicy({ context, target, env, cwd }: WindowsMxcPreparation) {
  if (context.mode !== "standard") throw new Error("Windows MXC 仅用于标准模式。");
  const actualCwd = fs.realpathSync.native(cwd);
  if (!isWithin(context.workspaceRealPath, actualCwd)) throw new Error("Windows 命令的工作目录必须在当前项目内。");
  const runtime = ensureDevelopmentRuntime(context.workspaceRealPath, path.dirname(context.runtimeRoot));
  if (runtime.root !== context.runtimeRoot) throw new Error("项目目录已变化，请重新打开项目。");
  const config = buildExecutionPolicy(context);
  const environment = environmentFor(context, env);
  const writeRoots = [context.workspaceRealPath, context.runtimeRoot]
    .map(root => fs.realpathSync.native(root));
  if (writeRoots.some(root => root === path.win32.parse(root).root)) throw new Error("标准模式不能把整个磁盘设为可写。");
  const candidateTools = context.windowsToolchainRoots ?? (context.windowsToolchainRoot ? [context.windowsToolchainRoot] : []);
  const toolsRoots = [...new Set(candidateTools.map(dir => dirIfPresent(dir, actualCwd)).filter((dir): dir is string => !!dir))];
  const managedTools = canonicalPolicyPath(path.join(emHome(), "runtime-tools"), actualCwd);
  // Only the current component directories may be read beneath runtime-tools.
  // Do not resolve a junction into a new authorized root.
  const allowedManaged = [
    path.join(managedTools, "git", gitManifest.version + "-" + process.arch),
    path.join(managedTools, "node", "node-" + toolchain.node.version + "-" + process.arch),
  ];
  if (candidateTools.some(dir => isWithin(path.resolve(emHome(), "runtime-tools"), dir)
    && path.relative(dir, canonicalPolicyPath(dir, actualCwd)) !== "")) {
    throw new Error("托管工具路径已变化。");
  }
  const managedRoots = toolsRoots.filter(dir => isWithin(managedTools, dir));
  if ((toolsRoots.some(dir => isWithin(dir, managedTools)) || managedRoots.some(dir => !allowedManaged.some(expected => path.relative(expected, dir) === "")))) {
    throw new Error("无效的托管工具目录。");
  }
  const usingManaged = managedRoots.length > 0;
  if (usingManaged && writeRoots.some(root => isWithin(root, managedTools) || isWithin(managedTools, root))) {
    throw new Error("项目或开发运行区与 Momentum 安装资源目录重叠。");
  }
  // PSEC uses one deny list for reads and writes. Its write grants never cover the
  // component directory, and the only read grant inside runtime-tools is the installed toolchain.
  const denied = [...(config.filesystem.denyRead ?? []), ...(config.filesystem.denyWrite ?? [])]
    .map(file => windowsDenyPath(typeof file === "string" ? file : file.path, actualCwd))
    .filter(file => !(usingManaged && file === managedTools));
  // The current project runtime intentionally lives beneath the common runtime-root deny.
  if (denied.some(file => isWithin(file, context.workspaceRealPath))) throw new Error("项目目录与受保护的系统或应用目录重叠。");
  const hostProfileRoots = [os.homedir(), process.env.APPDATA, process.env.LOCALAPPDATA].map(file => file && canonicalPolicyPath(file, actualCwd));
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const installation = context.packagedInstallRoot && canonicalPolicyPath(context.packagedInstallRoot, actualCwd);
  for (const protectedRoot of [installation, ...toolsRoots]) {
    if (protectedRoot && protectedRoot === path.parse(protectedRoot).root) throw new Error("不能授权整个磁盘。");
    if (protectedRoot && writeRoots.some(root => isWithin(root, protectedRoot) || isWithin(protectedRoot, root))) {
      throw new Error("项目或开发运行区与 Momentum 安装资源目录重叠。");
    }
  }
  const pathReads = [systemRoot, ...(environment.PATH ?? "").split(";")]
    .map(value => dirIfPresent(value.replace(/^"|"$/g, ""), actualCwd))
    .filter((dir): dir is string => !!dir
      && dir !== path.win32.parse(dir).root
      && !(usingManaged && (isWithin(managedTools, dir) || isWithin(dir, managedTools)))
      && !hostProfileRoots.some(root => root && isWithin(dir, root))
      && !denied.some(file => isWithin(file, dir))
      && !toolsRoots.some(toolRoot => isWithin(dir, toolRoot) || isWithin(toolRoot, dir))
      && !writeRoots.some(root => isWithin(root, dir)));
  // A per-user NSIS install may live under AppData. Grant only its bundled tools subtree.
  const readRoots = [...new Set([...pathReads, ...toolsRoots])];
  const enumeratePaths = [...new Set([...writeRoots, ...readRoots].flatMap(ancestorsOf))]
    .filter(dir => ![...writeRoots, ...readRoots].some(root => isWithin(root, dir)) && !denied.some(file => isWithin(file, dir)));
  const commandLine = "argv" in target
    ? structuredWindowsCommand(target.argv, actualCwd, environment)
    : target.shell === "powershell"
      ? windowsCommandLine(systemPowerShell(), powerShellArgs(target.command))
      : windowsCommandLine(path.win32.join(systemRoot, "System32", "cmd.exe"), ["/d", "/s", "/c"]) + ' "' + target.command + '"';
  return { actualCwd, commandLine, environment, writeRoots, readRoots, enumeratePaths, denied, allowedDomains: config.network.allowedDomains ?? [] };
}

export type WindowsMxcPolicy = ReturnType<typeof prepareWindowsMxcPolicy>;
