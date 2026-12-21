/**
 * 项目运行进程管理 - 多命令独立启停、内存日志
 *
 * 检测入口：只读 <project>/.momentum/run.json（Mint 开发完生成）。
 */

import { spawn, execSync, type ChildProcess } from "child_process";
import { existsSync, readFileSync, writeFileSync, watch } from "node:fs";
import { join, resolve } from "node:path";
import http from "node:http";
import { BrowserWindow } from "electron";
import { resolveHome } from "../utils/paths";
import { createCodingAwareDecoder } from "./background-shell/encoding";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";

/** 已知 platform 值（前端配色用），未列出的用默认色 */
export type RunPlatform =
  | "react" | "vue" | "nextjs" | "nuxt" | "angular" | "svelte"
  | "spring" | "django" | "flask" | "fastapi" | "nodejs" | "rails" | "laravel" | "go" | "rust" | "dotnet"
  | "react-native" | "expo" | "flutter"
  | "electron" | "tauri"
  | "python" | "shell";

export interface Runnable {
  id: string;            // = run_command，唯一标识
  platform: string;      // 技术栈，保留原值，前端兜底配色
  label: string;
  run_command: string;
  cwd?: string;          // 工作目录（相对项目根），默认 "."
  install_command?: string;  // 依赖安装命令
  url?: string;          // 启动后访问地址
}

export interface ProcessStatus {
  running: boolean;
  pid?: number;
  run_command?: string;
  output: string[];
  /** 服务就绪（有 url 配置时：HTTP 探测 2xx/3xx；无 url 的进程不参与 ready 语义） */
  ready?: boolean;
}

interface ProcessInfo {
  proc: ChildProcess;
  projectPath: string;
  cwd: string;
  closed?: boolean;
  pid: number;
  run_command: string;
  output: string[];
  /** close 后存活探测轮询：bash 退出但 detached 组内进程仍在运行时挂起，组死亡后清理 */
  monitorTimer?: NodeJS.Timeout;
  /** 服务就绪探测（run.json 配置了 url 时启用）：进程在跑 ≠ 服务已起，HTTP 200 才亮绿灯 */
  url?: string;
  ready?: boolean;
  readyTimer?: NodeJS.Timeout;
  readyNotified?: boolean;
}

const processes = new Map<string, ProcessInfo>(); // key = run_command
const stoppingProcesses = new Set<ProcessInfo>();
const MAX_LOG = 500;

function ownsProcess(info: ProcessInfo, projectPath: string): boolean {
  return resolve(info.projectPath) === resolve(resolveHome(projectPath));
}

/** 补全 PATH 并清洗 AI 供应商/引擎内部凭据，避免运行面板子进程继承主进程密钥 */
function buildEnv(): NodeJS.ProcessEnv {
  const extra = process.platform === "win32"
    ? [`${process.env.ProgramFiles}\\nodejs`, `${process.env.APPDATA}\\npm`]
    : ["/opt/homebrew/bin", "/usr/local/bin"];
  const sep = process.platform === "win32" ? ";" : ":";
  const base = sanitizeInheritedEnvironment(process.env, { scope: "provider" });
  const existingPath = base.PATH ?? Object.entries(base).find(([key]) => key.toUpperCase() === "PATH")?.[1] ?? "";
  for (const key of Object.keys(base)) {
    if (key.toUpperCase() === "PATH") delete base[key];
  }
  return { ...base, PATH: [...extra, existingPath].filter(Boolean).join(sep) };
}

function broadcast(projectPath: string, commandId: string, line: string, stream: "stdout" | "stderr"): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("process:output", { projectPath, commandId, line, stream });
  }
}

function broadcastStatus(projectPath: string, commandId: string, running: boolean, ready?: boolean): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send("process:status-changed", { projectPath, commandId, running, ready });
  }
}

/** 探测进程组是否存活（detached 进程组；Windows 无组概念，close 即视为退出） */
function isGroupAlive(pid: number): boolean {
  if (process.platform === "win32" || pid <= 0) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    // EPERM：进程存在（无权限发信号）→ 视为存活；ESRCH：进程不存在
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** 读 run.json，返回所有命令配置 */
function readRunJson(projectPath: string): Runnable[] {
  const runJson = join(resolveHome(projectPath), ".momentum", "run.json");
  if (!existsSync(runJson)) return [];
  try {
    const data = JSON.parse(readFileSync(runJson, "utf-8"));
    const commands = (data.commands as Array<Record<string, unknown>>) || [];
    const result: Runnable[] = [];
    for (const c of commands) {
      if (!c.run_command) continue;
      result.push({
        id: c.run_command as string,
        platform: (c.platform as string) || "nodejs",
        label: (c.label as string) || (c.run_command as string),
        run_command: c.run_command as string,
        cwd: c.cwd as string | undefined,
        install_command: c.install_command as string | undefined,
        url: c.url as string | undefined,
      });
    }
    return result;
  } catch (e) {
    // 损坏 run.json 按无脚本处理、文件保留（等待下次保存重建）——不自动删除：与 Mint 写入窗口重叠时可能误伤半截但正在落盘的文件
    console.error(`[process] run.json 解析失败，运行面板按无脚本展示: ${runJson}`, e);
    return [];
  }
}

/** 查单条命令配置 */
function getCommandConfig(projectPath: string, commandId: string): Runnable | undefined {
  return readRunJson(projectPath).find((r) => r.id === commandId);
}

/** 写 run.json（前端编辑/删除脚本后保存）。保留原文件其余字段与条目的未知字段
 *  （兼容旧版/自定义扩展字段，仅覆盖已知字段）；文件变化经 runJsonWatchers 广播 → 前端自动刷新 */
export function saveRunJson(projectPath: string, runnables: Runnable[]): void {
  const runJson = join(resolveHome(projectPath), ".momentum", "run.json");
  let extra: Record<string, unknown> = {};
  let oldCommands: Array<Record<string, unknown>> = [];
  if (existsSync(runJson)) {
    try {
      const old = JSON.parse(readFileSync(runJson, "utf-8")) as Record<string, unknown>;
      const { commands, ...rest } = old;
      extra = rest;
      oldCommands = Array.isArray(commands) ? (commands as Array<Record<string, unknown>>) : [];
    } catch { /* 解析失败则只写 commands */ }
  }
  const data = {
    ...extra,
    commands: runnables.map((r) => {
      // 按 id(= 旧 run_command)匹配原条目：保留未知字段，仅覆盖已知字段
      const orig = oldCommands.find((c) => c.run_command === r.id);
      return {
        ...(orig ?? {}),
        platform: r.platform,
        label: r.label,
        cwd: r.cwd || ".",
        run_command: r.run_command,
        url: r.url || "",
        ...(r.install_command ? { install_command: r.install_command } : {}),
      };
    }),
  };
  writeFileSync(runJson, JSON.stringify(data, null, 2) + "\n");
}

/** 检测启动配置 */
export function detectRunnable(projectPath: string): Runnable[] {
  return readRunJson(projectPath);
}

/** run.json 监听器(按 resolved 路径防重注册) */
const runJsonWatchers = new Map<string, { close: () => void; closed: Promise<void> }>();

/**
 * 监听 .momentum/run.json 变化 → 广播 → 前端运行面板自动重新检测。
 * Mint 直接写文件即可(无需 MCP 工具/手动刷新),链路自动闭环。
 */
export function ensureRunJsonWatch(projectPath: string): void {
  const resolved = resolve(resolveHome(projectPath));
  if (runJsonWatchers.has(resolved)) return;
  const dir = join(resolved, ".momentum");
  if (!existsSync(dir)) return;
  try {
    const watcher = watch(dir, (_event, filename) => {
      if (filename !== "run.json") return;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send("process:run-json-changed", { projectPath });
      }
    });
    const closed = new Promise<void>(done => {
      watcher.once("close", () => {
        runJsonWatchers.delete(resolved);
        done();
      });
    });
    watcher.on("error", () => watcher.close());
    runJsonWatchers.set(resolved, { close: () => watcher.close(), closed });
  } catch { /* 目录被删或不可读，下次 detect 时重试 */ }
}

export async function closeRunJsonWatchers(matches: (directory: string) => boolean): Promise<void> {
  const closing: Promise<void>[] = [];
  for (const [directory, watcher] of runJsonWatchers) {
    if (!matches(directory)) continue;
    closing.push(watcher.closed);
    watcher.close();
  }
  await Promise.all(closing);
}

/** 保留按命令去重的约定。其他项目已在运行同名命令时返回 false，调用方不应打开日志。 */
export function startProcess(projectPath: string, commandId: string, port?: number, beforeStart?: (directory: string) => void): boolean {
  const resolved = resolveHome(projectPath);
  const existing = processes.get(commandId);
  if (existing) return ownsProcess(existing, projectPath);

  const config = getCommandConfig(projectPath, commandId);
  const run_command = commandId;
  const cwd = config?.cwd ? join(resolved, config.cwd) : resolved;
  beforeStart?.(cwd);

  const isWin = process.platform === "win32";
  const shell = isWin ? "cmd.exe" : "bash";
  // cmd.exe 解析命令字符串。用 /s 去掉外层引号，保留命令内部的引号和空格。
  const shellArgs = isWin ? ["/d", "/s", "/c", `"${run_command}"`] : ["-c", run_command];

  const env = buildEnv();
  if (port) env.PORT = String(port);

  const proc = spawn(shell, shellArgs, {
    cwd,
    env,
    detached: !isWin,
    shell: false,
    windowsVerbatimArguments: isWin,
  });

  const info: ProcessInfo = { proc, projectPath: resolved, cwd, pid: proc.pid ?? -1, run_command, output: [] };
  processes.set(commandId, info);
  // 启动成功即广播真实状态（此前只广播 false，前端 true 全靠自行 set + 拉取，事件错序时无自愈）
  broadcastStatus(projectPath, commandId, true);

  const pushLog = (line: string, stream: "stdout" | "stderr") => {
    info.output.push(line);
    if (info.output.length > MAX_LOG) info.output.shift();
    broadcast(projectPath, commandId, line, stream);
  };

  // 服务就绪探测：进程在跑 ≠ 服务已起——配置了 url 则轮询 HTTP 2xx/3xx（就绪停；
  // 未就绪每 5s 探测直到退出——dev server 启动慢/端口冲突都靠它显性化，「成功可见」）
  const url = config?.url?.trim();
  if (url) {
    info.url = url;
    info.ready = false;
    info.readyTimer = setInterval(() => {
      const current = processes.get(commandId);
      if (!current || current !== info) {
        if (info.readyTimer) clearInterval(info.readyTimer);
        return;
      }
      const req = http.get(url, { timeout: 3000 }, (res) => {
        res.resume();
        const ok = res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 400;
        if (ok) {
          if (info.readyTimer) clearInterval(info.readyTimer);
          info.ready = true;
          if (!info.readyNotified) {
            info.readyNotified = true;
            pushLog(`[服务已就绪: ${url}]`, "stdout");
          }
          broadcastStatus(projectPath, commandId, true, true);
        }
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => { /* 服务未起，继续探测 */ });
    }, 5000);
  }

  // 流式解码（chunk 截断多字节字符不再 U+FFFD）；ANSI 保留原文——
  // 前端日志渲染 ansiToHtml 转彩色（终端体验），不再剥离
  const outDec = createCodingAwareDecoder();
  const errDec = createCodingAwareDecoder();
  proc.stdout?.on("data", (chunk: Buffer) => {
    outDec.feed(chunk).split("\n").filter(Boolean).forEach((l) => pushLog(l, "stdout"));
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    errDec.feed(chunk).split("\n").filter(Boolean).forEach((l) => pushLog(l, "stderr"));
  });
  proc.on("close", (_code, _signal) => {
    info.closed = true;
    if (processes.get(commandId) !== info) return;
    // bash 退出 ≠ 进程组死亡：detached 组内子进程（如 vite）可能仍在运行——
    // 探测组存活，存活则保留状态（停止按钮仍可 kill 整组），挂轮询直到真正死亡
    if (isGroupAlive(info.pid)) {
      broadcast(projectPath, commandId, "[shell 已退出，进程仍在运行，持续监控]", "stdout");
      info.monitorTimer = setInterval(() => {
        if (isGroupAlive(info.pid)) return;
        clearInterval(info.monitorTimer);
        if (processes.get(commandId) === info) {
          processes.delete(commandId);
          if (info.readyTimer) clearInterval(info.readyTimer);
          broadcast(projectPath, commandId, "[进程已退出]", "stdout");
          broadcastStatus(projectPath, commandId, false);
        }
      }, 3000);
      return;
    }
    processes.delete(commandId);
    if (info.readyTimer) clearInterval(info.readyTimer);
    broadcast(projectPath, commandId, "[进程已退出]", "stdout");
    broadcastStatus(projectPath, commandId, false);
  });
  proc.on("error", (err) => {
    pushLog(`[启动失败] ${err.message}`, "stderr");
    // spawn 失败：清理 Map + 广播 false（此前只写日志，Map 残留导致状态永远显示运行中）
    if (processes.get(commandId) === info) {
      processes.delete(commandId);
      if (info.readyTimer) clearInterval(info.readyTimer);
      broadcastStatus(projectPath, commandId, false);
    }
  });
  return true;
}

/** 安装依赖（一次性命令，输出广播到同一 commandId 日志） */
/** 停止进程（杀整树 + 销毁日志） */
export function stopProcess(commandId: string, projectPath?: string): void {
  const info = processes.get(commandId);
  if (!info || (projectPath !== undefined && !ownsProcess(info, projectPath))) return;
  if (info.monitorTimer) clearInterval(info.monitorTimer);
  if (info.readyTimer) clearInterval(info.readyTimer);
  // The UI can show "stopped" immediately, but deletion must wait for the process to release its cwd.
  stoppingProcesses.add(info);
  const settled = () => {
    if (info.closed && !isGroupAlive(info.pid)) {
      stoppingProcesses.delete(info);
      return;
    }
    setTimeout(settled, 200).unref();
  };
  try {
    if (process.platform === "win32" && info.pid > 0) {
      spawn("taskkill", ["/pid", String(info.pid), "/T", "/F"])
        .on("error", () => {}).once("close", settled);
    } else if (info.pid > 0) {
      process.kill(-info.pid, "SIGTERM");
      settled();
    } else {
      settled();
    }
  } catch { settled(); }
  processes.delete(commandId);
  // 停止即广播真实状态（前端 stop 自身 set false 与之幂等）
  broadcastStatus(projectPath ?? info.projectPath, commandId, false);
}

/**
 * 退出清场：收掉运行面板起的全部进程组。
 *
 * 为什么必须由 EM 来收：这些进程是 detached 独立进程组（Unix），EM 退出不会带走它们，
 * 而 EM 一旦退出就再也管不到——下次启动面板显示「未运行」、端口却仍被占。
 * 与 stopProcess 的差别：不广播状态、不清 Map（窗口正在关闭，进程正被清场）。
 * 由 index.ts 的退出清场在 SIGTERM 后再补一发 SIGKILL。
 */
export function snapshotProcessPids(): number[] {
  return [...processes.values()].map((info) => info.pid).filter((pid) => pid > 0);
}

export function stopAllProcesses(signal: NodeJS.Signals = "SIGTERM", pids: readonly number[] = snapshotProcessPids()): number {
  let sent = 0;
  for (const pid of pids) {
    try {
      if (process.platform === "win32") {
        spawn("taskkill", ["/pid", String(pid), "/T", "/F"]).on("error", () => {});
      } else {
        process.kill(-pid, signal);
      }
      sent++;
    } catch { /* 进程组已退出 */ }
  }
  return sent;
}

/** 重启：停旧进程 → 等旧进程组退出（防端口未释放，最多 5s）→ 启新进程。
 *  async 保证 IPC resolve 时新进程已就位——此前 setTimeout 500ms 窗口内
 *  前端 loadStatus 拉到空 Map 返回 false，覆盖 true 导致重启后状态丢失 */
export async function restartProcess(projectPath: string, commandId: string, beforeStart?: (directory: string) => void): Promise<boolean> {
  const old = processes.get(commandId);
  if (old && !ownsProcess(old, projectPath)) return false;
  stopProcess(commandId, projectPath);
  if (old && process.platform !== "win32") {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && isGroupAlive(old.pid)) {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  beforeStart?.(projectPath);
  return startProcess(projectPath, commandId, undefined, beforeStart);
}

/** 获取单条命令状态 */
export function getStatus(commandId: string, projectPath?: string): ProcessStatus {
  const info = processes.get(commandId);
  if (!info || (projectPath !== undefined && !ownsProcess(info, projectPath))) {
    return { running: false, output: [] };
  }
  return { running: true, pid: info.pid, run_command: info.run_command, output: [...info.output], ready: info.ready };
}

/** 活动入口只需当前项目的进程 ID，无需拉取各命令的日志。 */
export function getRunningIds(projectPath?: string): string[] {
  if (projectPath === undefined) return Array.from(processes.keys());
  return [...processes].filter(([, info]) => ownsProcess(info, projectPath)).map(([id]) => id);
}

export function hasRunningProjectProcess(matches: (directory: string) => boolean): boolean {
  return [...processes.values(), ...stoppingProcesses].some(process => matches(process.projectPath) || matches(process.cwd));
}

/** 检测端口占用状态 */
export function checkPort(port: number): { free: boolean; pid?: number; name?: string } {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return { free: true };
  }
  try {
    let output = "";
    if (process.platform === "win32") {
      output = execSync(`netstat -ano | findstr :${port}`, { encoding: "utf-8", timeout: 3000 });
    } else {
      output = execSync(`lsof -i :${port} -P -n -t`, { encoding: "utf-8", timeout: 3000 });
    }
    const pid = parseInt(output.trim().split("\n")[0]);
    if (!pid) return { free: true };
    // 获取进程名
    try {
      const name = process.platform === "win32"
        ? execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: "utf-8", timeout: 2000 }).split(",")[0]?.replace(/"/g, "")
        : execSync(`ps -p ${pid} -o comm=`, { encoding: "utf-8", timeout: 2000 }).trim();
      return { free: false, pid, name };
    } catch {
      return { free: false, pid };
    }
  } catch {
    return { free: true };
  }
}

/** 释放端口（kill 占用进程） */
export function killPort(port: number): boolean {
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    return false;
  }
  try {
    if (process.platform === "win32") {
      const out = execSync(`netstat -ano | findstr :${port}`, { encoding: "utf-8" });
      const pid = out.trim().split(/\s+/).pop();
      if (pid) execSync(`taskkill /PID ${pid} /F`, { timeout: 5000 });
    } else {
      execSync(`lsof -i :${port} -P -n -t | xargs kill -9`, { timeout: 5000 });
    }
    return true;
  } catch {
    return false;
  }
}
