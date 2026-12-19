/**
 * 用户环境提取 — GUI 应用由 launchd (macOS) 或 desktop launcher (Linux) 启动,
 * 只继承最小环境(/usr/bin:/bin:/usr/sbin:/sbin 等),
 * 不含用户 shell 配置(.zprofile/.zshrc/.bashrc)里的 flutter/node/java/android 等工具链路径。
 * 启动早期在后台异步拉取一次并注入主进程，不阻塞首窗创建；
 * 真正需要完整工具链 PATH 的命令可按需 await waitForUserEnv()。
 * Windows GUI 继承注册表用户环境变量,无此问题。
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let loadingPromise: Promise<void> | null = null;

/** shell 会话相关变量:注入会误导子进程(如 PWD 指向 shell 启动目录) */
const SKIP_VARS = new Set(["PWD", "OLDPWD", "SHLVL", "_", "ZDOTDIR", "MOMENTUM_HOME", "PI_CODING_AGENT_DIR"]);

export function loadUserEnv(): void {
  if (loadingPromise || process.platform === "win32") return;
  const userShell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash");
  const homedir = os.homedir();
  const isZsh = userShell.endsWith("zsh");
  const rcCandidate = isZsh ? path.join(homedir, ".zshrc") : path.join(homedir, ".bashrc");
  const sourceCmd = fs.existsSync(rcCandidate) ? `source "${rcCandidate}" >/dev/null 2>&1; ` : "";

  const initialEnv = { ...process.env };
  loadingPromise = new Promise<void>((resolve) => {
    execFile(
      userShell,
      ["-lc", `${sourceCmd}env`],
      { encoding: "utf-8", timeout: 5000 },
      (error, stdout) => {
        if (error) {
          // 失败保持默认环境(有 buildEnv 兜底),不阻塞启动
          console.warn("[env] 提取用户环境失败(保持默认):", error.code ?? error.signal);
          resolve();
          return;
        }
        for (const line of String(stdout ?? "").split("\n")) {
          const eq = line.indexOf("=");
          if (eq <= 0) continue;
          const key = line.slice(0, eq);
          const value = line.slice(eq + 1);
          if (SKIP_VARS.has(key) || !value) continue;
          if (key === "PATH") {
            // PATH 前置合并:shell 完整 PATH 优先,保留 GUI 原有(系统最小集)兜底
            if (!process.env.PATH?.startsWith(value)) {
              process.env.PATH = `${value}:${process.env.PATH ?? ""}`;
            }
          } else if (process.env[key] === initialEnv[key]) {
            // 启动期间其他模块已写入的新值不能被较早创建的 shell 覆盖。
            process.env[key] = value;
          }
        }
        resolve();
      },
    );
  });
}

/** 等待后台用户环境变量提取完成（Windows 或未启动时立即返回）。 */
export function waitForUserEnv(): Promise<void> {
  return loadingPromise ?? Promise.resolve();
}
