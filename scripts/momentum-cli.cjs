#!/usr/bin/env node
/**
 * Momentum 命令行启动入口：`momentum [dir]`
 *
 * 用法：
 *   momentum               启动或聚焦 Momentum 窗口
 *   momentum .             在 Momentum 中打开当前目录
 *   momentum <目录路径>     在 Momentum 中直接打开指定目录
 *
 * 可通过环境变量 `MOMENTUM_APP_PATH` 指定已安装的 Momentum 可执行文件路径。
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..");

function printHelp() {
  console.log([
    "用法: momentum [目录路径]",
    "",
    "示例:",
    "  momentum               启动或聚焦 Momentum",
    "  momentum .             在 Momentum 中打开当前目录",
    "  momentum ./my-project  在 Momentum 中打开指定项目目录",
    "",
    "选项:",
    "  -h, --help             显示帮助信息",
    "  -v, --version          显示版本号",
    "",
    "环境变量:",
    "  MOMENTUM_APP_PATH      手动指定 Momentum 可执行文件路径",
  ].join("\n"));
}

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    return pkg.version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function resolveTargetDir(rawArg) {
  const expanded = rawArg === "~"
    ? os.homedir()
    : rawArg.startsWith("~/") || rawArg.startsWith("~\\")
      ? path.join(os.homedir(), rawArg.slice(2))
      : rawArg;
  const resolved = path.resolve(process.cwd(), expanded);
  const stat = fs.statSync(resolved, { throwIfNoEntry: false });
  if (!stat) {
    console.error(`[momentum] 目录不存在: ${resolved}`);
    process.exit(1);
  }
  if (!stat.isDirectory()) {
    console.error(`[momentum] 目标路径不是文件夹: ${resolved}`);
    process.exit(1);
  }
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function findInstalledAppBinary() {
  const override = process.env.MOMENTUM_APP_PATH && process.env.MOMENTUM_APP_PATH.trim();
  if (override) {
    // 允许 macOS 用户直接传入 .app 包路径
    const macBinary = process.platform === "darwin" && override.endsWith(".app")
      ? path.join(override, "Contents", "MacOS", "Momentum")
      : override;
    if (fs.existsSync(macBinary)) return macBinary;
    console.error(`[momentum] MOMENTUM_APP_PATH 指向的路径不存在: ${override}`);
    process.exit(1);
  }

  const candidates = [];
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    const programFiles = process.env.ProgramFiles || "C:\\Program Files";
    const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    if (localAppData) candidates.push(path.join(localAppData, "Programs", "Momentum", "Momentum.exe"));
    candidates.push(path.join(programFiles, "Momentum", "Momentum.exe"));
    candidates.push(path.join(programFilesX86, "Momentum", "Momentum.exe"));
  } else if (process.platform === "darwin") {
    candidates.push("/Applications/Momentum.app/Contents/MacOS/Momentum");
    candidates.push(path.join(os.homedir(), "Applications", "Momentum.app", "Contents", "MacOS", "Momentum"));
  } else {
    candidates.push("/opt/Momentum/momentum");
    candidates.push("/usr/lib/momentum/momentum");
    candidates.push(path.join(os.homedir(), ".local", "bin", "momentum-app"));
  }

  return candidates.find((candidate) => fs.existsSync(candidate));
}

function main() {
  const args = process.argv.slice(2);
  let rawTarget;
  const passthrough = [];
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!afterDoubleDash && (arg === "-h" || arg === "--help")) {
      printHelp();
      return;
    }
    if (!afterDoubleDash && (arg === "-v" || arg === "--version")) {
      console.log(readVersion());
      return;
    }
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg === "--open") {
      rawTarget = args[++i];
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("--open=")) {
      rawTarget = arg.slice("--open=".length);
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) {
      passthrough.push(arg);
      continue;
    }
    if (!rawTarget) rawTarget = arg;
    else passthrough.push(arg);
  }

  const targetDir = rawTarget ? resolveTargetDir(rawTarget) : undefined;
  const appBinary = findInstalledAppBinary();

  if (appBinary) {
    const launchArgs = [...passthrough, ...(targetDir ? ["--open", targetDir] : [])];
    const child = spawn(appBinary, launchArgs, {
      detached: true,
      stdio: "ignore",
      cwd: targetDir || process.cwd(),
    });
    child.unref();
    return;
  }

  // 源码仓开发兜底：若当前包内已安装 electron 且主进程产物已构建，则直接通过本地 Electron 唤起
  const electronCli = path.join(repoRoot, "node_modules", "electron", "cli.js");
  const builtMain = path.join(repoRoot, "app", "main", "dist", "main.cjs");
  if (fs.existsSync(electronCli) && fs.existsSync(builtMain)) {
    const launchArgs = [
      electronCli,
      repoRoot,
      ...passthrough,
      ...(targetDir ? ["--open", targetDir] : []),
    ];
    const child = spawn(process.execPath, launchArgs, {
      detached: true,
      stdio: "ignore",
      cwd: repoRoot,
    });
    child.unref();
    return;
  }

  console.error(
    "[momentum] 未找到已安装的 Momentum 客户端。\n" +
    "请先安装桌面端应用，或通过环境变量 MOMENTUM_APP_PATH 指定可执行文件路径；\n" +
    "若在源码仓开发，请先执行 npm run build:main 与 npm run build:preload。",
  );
  process.exit(1);
}

main();
