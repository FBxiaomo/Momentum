import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveHome } from "../utils/paths";

/** 需要消费紧跟其后的一个参数值的常见 Electron / Chromium / Node 命令行选项 */
const OPTIONS_WITH_VALUE = new Set([
  "--open",
  "--user-data-dir",
  "--disk-cache-dir",
  "--inspect",
  "--inspect-brk",
  "--inspect-port",
  "--remote-debugging-port",
  "--remote-debugging-address",
  "--lang",
  "--log-file",
  "--proxy-server",
  "--proxy-pac-url",
  "--proxy-bypass-list",
  "--host-rules",
  "--host-resolver-rules",
  "--js-flags",
  "--ozone-platform",
  "--enable-features",
  "--disable-features",
  "--disable-blink-features",
  "--trace-startup-file",
  "--crash-dumps-dir",
  "--type",
  "--app-path",
  "--require",
  "-r",
]);

/** Electron 开发态入口参数识别（例如 `electron .` 或 `electron app/main/dist/main/index.js`） */
function isDevEntrypointArg(arg: string): boolean {
  if (arg === "." || arg === "./" || arg === ".\\") return true;
  const lower = arg.toLowerCase();
  return (
    lower.endsWith(".js") ||
    lower.endsWith(".cjs") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".asar")
  );
}

/**
 * 将候选路径解析为规范化的已存在本地目录路径。
 * 支持 `file://` URL、`~` 展开与相对路径；不存在或为普通文件时返回 `undefined`。
 */
export function resolveExistingDirectory(rawPath: string, cwd?: string): string | undefined {
  const trimmed = rawPath.trim();
  if (!trimmed) return undefined;

  let candidate = trimmed;
  if (/^file:\/\//i.test(candidate)) {
    try {
      candidate = fileURLToPath(candidate);
    } catch {
      return undefined;
    }
  }

  candidate = resolveHome(candidate);
  const resolved = path.isAbsolute(candidate)
    ? path.resolve(candidate)
    : path.resolve(cwd || process.cwd(), candidate);

  try {
    const stat = fs.statSync(resolved, { throwIfNoEntry: false });
    if (!stat?.isDirectory()) return undefined;
    try {
      return fs.realpathSync.native(resolved);
    } catch {
      return resolved;
    }
  } catch {
    return undefined;
  }
}

export interface LaunchDirectoryParseOptions {
  /** 是否为打包态（默认 true）；开发态会跳过 Electron 入口参数（如 `.` 或入口脚本） */
  isPackaged?: boolean;
  /** 解析相对路径所用的工作目录（如 second-instance 传入的 workingDirectory） */
  cwd?: string;
}

export interface LaunchDirectoryParseResult {
  /** 成功解析的规范化本地目录路径 */
  dirPath?: string;
  /** 显式传入了目标参数但不是有效目录时，记录原始参数便于日志提示 */
  invalidArg?: string;
}

/**
 * 从进程 `argv` 中提取待直接打开的本地目录参数。
 *
 * 优先级：
 * 1. 显式 `--open <dir>` 或 `--open=<dir>`（打包态与开发态均零歧义）
 * 2. 位置参数（跳过 Electron/Chromium 标志、macOS `-psn_*`、Squirrel 安装参数，
 *    开发态自动跳过首个 Electron 入口脚本或 `.`）
 */
export function parseLaunchDirectory(
  argv: readonly string[],
  opts: LaunchDirectoryParseOptions = {},
): LaunchDirectoryParseResult {
  const isPackaged = opts.isPackaged ?? true;
  const cwd = opts.cwd;

  let explicitTarget: string | undefined;
  const positionalArgs: string[] = [];
  let afterDoubleDash = false;

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    if (afterDoubleDash) {
      positionalArgs.push(arg);
      continue;
    }

    if (arg === "--") {
      afterDoubleDash = true;
      continue;
    }

    if (arg.startsWith("--open=")) {
      const value = arg.slice("--open=".length);
      if (value) explicitTarget = value;
      continue;
    }

    if (arg === "--open") {
      const next = argv[i + 1];
      if (next !== undefined) {
        explicitTarget = next;
        i++;
      }
      continue;
    }

    // 跳过 macOS LaunchServices 注入的 -psn_0_xxxx 与 Windows Squirrel 安装参数
    if (arg.startsWith("-psn_") || arg.startsWith("--squirrel-")) {
      continue;
    }

    if (arg.startsWith("-")) {
      // 带 `=` 的开关自带值，无需跳过下一项
      if (!arg.includes("=") && OPTIONS_WITH_VALUE.has(arg)) {
        i++;
      }
      continue;
    }

    positionalArgs.push(arg);
  }

  let candidate = explicitTarget;
  if (candidate === undefined) {
    let startIndex = 0;
    if (!isPackaged && positionalArgs.length > 0 && isDevEntrypointArg(positionalArgs[0]!)) {
      startIndex = 1;
    }
    candidate = positionalArgs[startIndex];
  }

  if (!candidate) return {};

  const dirPath = resolveExistingDirectory(candidate, cwd);
  if (!dirPath) return { invalidArg: candidate };
  return { dirPath };
}
