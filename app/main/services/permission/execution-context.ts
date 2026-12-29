import path from "node:path";
import fs from "node:fs";
import { developmentRuntimeFor, developmentRuntimesRoot, ensureDevelopmentRuntime, type DevelopmentRuntime } from "./development-runtime";
import { readManagedEnvironment } from "../tools/environment-tool";
import { usesWindowsMxc } from "../sandbox/windows-mxc-mode";
import { sshAgentSockets } from "../sandbox/compat-policy";
import { bundledWindowsToolchain, windowsToolchainEnvironment } from "../windows-toolchain";

import {
  isCredentialEnvName,
  isUnsafeExecutionEnvName,
  mergeWindowsPath,
  normalizeWindowsPath,
  sanitizeInheritedEnvironment,
  stripUnsafeExecutionEnv,
} from "./env-sanitizer";

/**
 * 会话权限模式
 * - `readonly` 只读模式：**读自由，其他一律拒绝**——不执行任何命令、不写入任何文件、
 *   不启用 MCP、不联网（`web_fetch`/`web_search` 这类工具本身就是外泄出口）。
 *   工具面按纯读白名单 fail-closed；高度敏感凭据仍禁止读取，因为工具结果会进入远程模型上下文，
 *   模型请求本身也是外发通道，不能把“没有联网工具”等同于“内容不会离开本机”。
 *   代价必须明说：不能构建 / 测试 / 装依赖，**连 `git log`、`git diff` 也不行**（都属执行）。
 *   定位是"只看不动"（审阅陌生项目、理解代码），不是日常开发。
 * - `standard` 标准模式（默认）：执行前判定 + 开发运行区隔离（HOME/TMPDIR/包缓存重定向）+ OS 沙盒。
 * - 自动审查使用宿主环境，敏感操作执行前由独立模型审查。保留模式标识以便切档时撤权。
 * - `full` 完全访问：不套沙盒，只保留系统核心/提权/持久化执行配置三类禁区判定。
 */
export type PermissionMode = "readonly" | "standard" | "auto-review" | "full";

/** 旧值别名（会话缓存/设置里可能残留），统一归一到当前档位。 */
export const LEGACY_PERMISSION_MODE_ALIASES: Record<string, PermissionMode> = {
  restricted: "readonly",
  sandbox: "readonly",
};

/** 会话缓存中的旧值/缺省值统一归一；缺省沿用产品默认的标准模式。 */
export function normalizePermissionMode(raw?: string): PermissionMode {
  if (raw === "full" || raw === "bypassPermissions") return "full";
  // Codex 侧写法（auto_review / 代我审批）与界面档位名互相兼容，任一路径写入都能回到同一档。
  if (raw === "auto-review" || raw === "auto_review") return "auto-review";
  return LEGACY_PERMISSION_MODE_ALIASES[raw ?? ""] ?? (raw === "readonly" ? "readonly" : "standard");
}

/** 是否使用宿主目录和原生命令执行。自动审查仍有独立的审批和凭据策略。 */
export function usesNativeExecution(mode: PermissionMode): boolean {
  return mode === "full" || mode === "auto-review";
}

const PERMISSION_MODE_RANK: Record<PermissionMode, number> = {
  readonly: 0,
  standard: 1,
  "auto-review": 2,
  full: 3,
};

/** 只要新模式更严格，就必须立即撤销旧执行上下文，而不只处理 full → 其它档。 */
export function isPermissionModeTightening(previous: string | undefined, next: string | undefined): boolean {
  if (previous === undefined || next === undefined) return false;
  return PERMISSION_MODE_RANK[normalizePermissionMode(next)] < PERMISSION_MODE_RANK[normalizePermissionMode(previous)];
}

export interface ExecutionContext {
  mode: PermissionMode;
  workspaceRealPath: string;
  runtimeRoot: string;
  windowsToolchainRoot?: string;
  /** Read-only tool roots granted to the Windows MXC sandbox (Node, Git, Portable Git). */
  windowsToolchainRoots?: string[];
  packagedInstallRoot?: string;
  environment: NodeJS.ProcessEnv;
  policyVersion: "2";
  /** 会话级执行所有者。Windows 用它隔离 ACL 沙盒 worker，避免权限模式在会话间串用。 */
  ownerId?: string;
  /** 宿主验证过的内置工具目录，供Windows隔离账户获得只读执行权限。 */
  bundledRuntimeRoot?: string;
}

/** 给已经编译好的策略绑定执行所有者；所有者不是模型参数，不能从工具输入伪造。 */
export function bindExecutionOwner(context: ExecutionContext, ownerId: string): ExecutionContext {
  return { ...context, ownerId };
}

function realWorkspace(workspace: string): string {
  const absolute = path.resolve(workspace);
  try { return fs.realpathSync.native(absolute); } catch { return absolute; }
}

function toolPathEntries(runtime: DevelopmentRuntime): string[] {
  const suffix = process.platform === "win32" ? "Scripts" : "bin";
  return [
    path.join(runtime.tools, "bin"),
    path.join(runtime.tools, "npm", "bin"),
    path.join(runtime.tools, "python", suffix),
    path.join(runtime.tools, "cargo", "bin"),
    path.join(runtime.tools, "go", "bin"),
    path.join(runtime.tools, "pnpm"),
    path.join(runtime.tools, "bun", "bin"),
  ];
}

export function createExecutionContext(
  workspace: string,
  mode: PermissionMode,
  additions: NodeJS.ProcessEnv = {},
  runtimeBaseRoot = developmentRuntimesRoot(),
): ExecutionContext {
  const workspaceRealPath = realWorkspace(workspace);
  const managed = readManagedEnvironment();
  const windowsTools = bundledWindowsToolchain(workspaceRealPath, { ...process.env, ...additions });
  const packagedInstallRoot = process.platform === "win32" && process.resourcesPath && !process.defaultApp
    ? path.dirname(process.resourcesPath) : undefined;
  // MXC prepares private directories and Git configuration off the main thread.
  const runtime = !usesNativeExecution(mode) && !usesWindowsMxc(process.platform, mode)
    ? ensureDevelopmentRuntime(workspaceRealPath, runtimeBaseRoot)
    : developmentRuntimeFor(workspaceRealPath, runtimeBaseRoot);
  if (mode === "full") {
    const fullEnvironment = {
      ...sanitizeInheritedEnvironment(process.env, { scope: "provider" }),
      ...(process.platform === "win32" ? normalizeWindowsPath(managed) : managed),
      ...(process.platform === "win32" ? normalizeWindowsPath(additions) : additions),
    };
    // 完全访问保留用户真实 CLI 环境（如 GH_TOKEN / AWS_* / HOME），但依然清洗宿主隐式继承的
    // AI 供应商密钥与 Momentum/Pi 引擎内部变量；显式传入的 managed / additions（如单个 MCP 的 config.env）照常保留。
    return {
      mode,
      workspaceRealPath,
      runtimeRoot: runtime.root,
      packagedInstallRoot,
      windowsToolchainRoots: windowsTools?.readRoots,
      environment: windowsTools ? windowsToolchainEnvironment(fullEnvironment, windowsTools) : fullEnvironment,
      policyVersion: "2",
    };
  }

  // 标准、只读与自动审查档：对隐式继承的宿主 process.env 做严格凭据清洗 + 危险加载变量剥离；
  // 显式传入的 managed 与 additions（如单个 MCP server 显式配置的 env）保留业务凭据，仅剥离代码注入变量。
  const inherited = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
  const managedEnvironment = stripUnsafeExecutionEnv(managed);
  const explicit = stripUnsafeExecutionEnv(additions);
  const base = { ...inherited, ...managedEnvironment, ...explicit };
  // 自动审查沿用严格的继承变量清洗，同时保留真实 HOME、临时目录和包缓存。
  if (mode === "auto-review") {
    return {
      mode, workspaceRealPath, runtimeRoot: runtime.root, policyVersion: "2",
      packagedInstallRoot,
      windowsToolchainRoots: windowsTools?.readRoots,
      environment: windowsTools ? windowsToolchainEnvironment(base, windowsTools) : base,
    };
  }
  const runtimePaths = toolPathEntries(runtime);
  const pathValue = process.platform === "win32"
    ? mergeWindowsPath(...runtimePaths, explicit.PATH, managedEnvironment.PATH, inherited.PATH)
    : [...runtimePaths, base.PATH ?? ""].filter(Boolean).join(path.delimiter);
  const environment: NodeJS.ProcessEnv = {
    ...base,
    HOME: runtime.home,
    USERPROFILE: runtime.home,
    TMPDIR: runtime.tmp,
    TMP: runtime.tmp,
    TEMP: runtime.tmp,
    XDG_CACHE_HOME: runtime.cache,
    XDG_CONFIG_HOME: runtime.config,
    XDG_STATE_HOME: runtime.state,
    NPM_CONFIG_PREFIX: path.join(runtime.tools, "npm"),
    npm_config_prefix: path.join(runtime.tools, "npm"),
    npm_config_global_prefix: path.join(runtime.tools, "npm"),
    NPM_CONFIG_CACHE: path.join(runtime.cache, "npm"),
    npm_config_cache: path.join(runtime.cache, "npm"),
    NPM_CONFIG_USERCONFIG: path.join(runtime.config, "npm", "npmrc"),
    npm_config_userconfig: path.join(runtime.config, "npm", "npmrc"),
    npm_config_globalconfig: path.join(runtime.config, "npm", "global-npmrc"),
    COREPACK_HOME: path.join(runtime.cache, "corepack"),
    PNPM_HOME: path.join(runtime.tools, "pnpm"),
    YARN_CACHE_FOLDER: path.join(runtime.cache, "yarn"),
    BUN_INSTALL: path.join(runtime.tools, "bun"),
    BUN_INSTALL_CACHE_DIR: path.join(runtime.cache, "bun"),
    PIP_CACHE_DIR: path.join(runtime.cache, "pip"),
    UV_CACHE_DIR: path.join(runtime.cache, "uv"),
    PYTHONUSERBASE: path.join(runtime.tools, "python"),
    GRADLE_USER_HOME: path.join(runtime.cache, "gradle"),
    MAVEN_OPTS: `${base.MAVEN_OPTS ?? ""} -Dmaven.repo.local=${path.join(runtime.cache, "maven")}`.trim(),
    CARGO_HOME: path.join(runtime.tools, "cargo"),
    GOPATH: path.join(runtime.tools, "go"),
    GOMODCACHE: path.join(runtime.cache, "go", "pkg", "mod"),
    GOBIN: path.join(runtime.tools, "go", "bin"),
    PUB_CACHE: path.join(runtime.cache, "dart"),
    DENO_DIR: path.join(runtime.cache, "deno"),
    DOTNET_CLI_HOME: path.join(runtime.home, ".dotnet"),
    NUGET_PACKAGES: path.join(runtime.cache, "nuget"),
    COMPOSER_HOME: path.join(runtime.config, "composer"),
    COMPOSER_CACHE_DIR: path.join(runtime.cache, "composer"),
    CCACHE_DIR: path.join(runtime.cache, "ccache"),
    PATH: pathValue,
    PWD: workspaceRealPath,
    INIT_CWD: workspaceRealPath,
    MOMENTUM_WORKSPACE: workspaceRealPath,
    MOMENTUM_RUNTIME: runtime.root,
  };
  if (process.platform === "win32") {
    environment.APPDATA = path.join(runtime.config, "AppData", "Roaming");
    environment.LOCALAPPDATA = path.join(runtime.state, "AppData", "Local");
  }
  // ssh-agent 通道：标准档「能 push、而私钥不进会话」的关键（只读档不执行 git）。
  // 为什么需要补：macOS 从 Finder / Dock 启动的应用**不继承 shell 环境**，`SSH_AUTH_SOCK` 常常缺失，
  // 而它正是 git 找到 agent 的唯一线索（发现逻辑与安全取舍见 sandbox/compat-policy）。
  // ⚠️ 这里只注入**变量**；沙盒是否放行那个 socket 由 access-policy 的 `allowUnixSockets` 决定 ——
  //    两者必须同时成立（只注入不放行 = 连接被 seatbelt 拒，命令会以 socket 错误失败）。
  if (!environment.SSH_AUTH_SOCK) {
    const agent = sshAgentSockets().find((socket) => fs.existsSync(socket));
    if (agent) environment.SSH_AUTH_SOCK = agent;
  }
  // Only legacy single-root bundles set windowsToolchainRoot; mixed roots use windowsToolchainRoots.
  const legacyBundleRoot = windowsTools && windowsTools.pathEntries.length === 2
    && fs.existsSync(path.join(windowsTools.root, "manifest.json")) ? windowsTools.root : undefined;
  return { mode, workspaceRealPath, windowsToolchainRoot: legacyBundleRoot,
    windowsToolchainRoots: windowsTools?.readRoots,
    packagedInstallRoot, runtimeRoot: runtime.root, environment: windowsTools ? windowsToolchainEnvironment(environment, windowsTools) : environment, policyVersion: "2" };
}

export const executionContextInternals = {
  isUnsafeEnvironmentName: isUnsafeExecutionEnvName,
  isCredentialEnvironmentName: isCredentialEnvName,
};
