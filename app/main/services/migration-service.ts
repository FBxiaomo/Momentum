/**
 * 项目/会话迁移服务 — 统一封装:扫描 → zip 打包 → 分块传输 → 缓存解压恢复
 *
 * 两端分离设计：
 * - 发送端:统一 prepareAndTransfer(projectPath, deviceId) —— 扫描 + 打包 zip + 传输
 * - 接收端:弹窗确认 → zip 收完整 → 缓存目录校验 → 解压落位 → 会话恢复(cwd 改写)
 *          → 注入系统消息给本机 Mint + 回执;全部恢复成功才删除缓存 zip
 *
 * 可靠性设计:
 * - zip 先整体校验哈希,再解压——中断不产生半成品项目目录(原子性)
 * - 恢复完才删缓存包;失败保留供排查/重试
 * - 单文件分块传输,协议简单(不再有逐文件扁平索引)
 *
 * 传输协议（WS JSON 消息,基于 network-service 通道,加密）:
 *   transfer-request  { fromName, projectName, zipName, zipSize, zipSha256, transferId }
 *   transfer-accept   { transferId }            → 接收端确认(两阶段握手)
 *   transfer-reject   { transferId }
 *   transfer-chunk    { transferId, index, total, data(base64) }  → zip 单文件分块
 *   transfer-complete { transferId }            → 接收端解压恢复完成后:
 *   transfer-done     { transferId, projectPath }  → 回执给发送端
 */

import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { pipeline } from "node:stream/promises";
// archiver 8.0 是 ESM 风格导出 class(ZipArchive)——主进程是 CJS bundle,用 require 取运行时
const { ZipArchive } = require("archiver") as {
  ZipArchive: new (opts?: Record<string, unknown>) => {
    pipe: (w: NodeJS.WritableStream) => void;
    file: (p: string, opts: { name: string }) => void;
    append: (data: Buffer, opts: { name: string }) => void;
    on: (e: string, cb: (err?: Error) => void) => void;
    finalize: () => Promise<void>;
  };
};
/** unzipper 的 zip 条目(类型局部定义,@types/unzipper 命名空间与 require 运行时不一致) */
interface ZipEntry extends NodeJS.ReadableStream {
  path: string;
  type: "Directory" | "File";
  autodrain: () => void;
}
const unzipper = require("unzipper") as {
  Open: { buffer(data: Buffer): Promise<{ files: Array<{ path: string; type: string; uncompressedSize: number; buffer(): Promise<Buffer> }> }> };
  Parse: () => NodeJS.ReadWriteStream & {
    on(e: "entry", cb: (entry: ZipEntry) => void): NodeJS.ReadWriteStream;
    on(e: "error", cb: (err: Error) => void): NodeJS.ReadWriteStream;
    on(e: "close", cb: () => void): NodeJS.ReadWriteStream;
    on(e: string, cb: (...args: unknown[]) => void): NodeJS.ReadWriteStream;
  };
};
import { networkService } from "./network-service";
import { broadcast } from "./ipc-broadcast";
import { ensureSessionManagerClass, getPiSessionDir, getPiSessionDirectoryPath } from "./pi-session-dir";
import { assertSessionIdAvailable, inspectProjectHistory, type OwnedProjectSession } from "./project-session-ownership";
import { headerBelongsToProject, journalEntries, parseSessionOwnershipHeader, sessionIdKey } from "./session-file-lookup";
import { rewriteSessionLocation } from "./project-session-relocation";
import { emHome } from "../utils/paths";

// ── 常量 ──
const CHUNK_SIZE = 256 * 1024; // 256KB/块
const MAX_TRANSFER_SIZE = 500 * 1024 * 1024; // 单次传输上限 500MB
/** 迁移缓存目录(接收端 zip 落位,恢复成功才删) */
const MIGRATION_CACHE_DIR = path.join(emHome(), "migration-cache");
const sessionPrefix = ".momentum-session/";
const simpleName = (name: unknown): name is string => typeof name === "string" && name !== "." && name !== ".." &&
  name.length > 0 && !/[\\/:*?"<>|\x00-\x1f]/u.test(name) && !/[. ]$/u.test(name) &&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name);

function snapshotSession(owner: OwnedProjectSession): Buffer {
  if (!fs.lstatSync(owner.file).isFile()) throw new Error("Session journal changed");
  const content = fs.readFileSync(owner.file, "utf8");
  const header = parseSessionOwnershipHeader(content);
  if (header?.id !== owner.sessionId || !headerBelongsToProject(header, owner.projectPath, owner.bound ? owner.workspacePath : undefined)) {
    throw new Error("Session ownership changed before packing");
  }
  // 传输不携带本机工作树绑定；把已证明归属的主会话表示成源项目的历史。
  return Buffer.from(rewriteSessionLocation(content, owner.projectPath));
}

/** 扫描到的单个文件(带大小 + 排除标记——排除项可见但默认不勾选) */
export interface ScanFileItem {
  relPath: string;
  absPath: string;
  size: number;
  excluded: boolean;
}

/** 主会话条目(会话名从 jsonl 的 session_info 提取,提取失败回退文件名) */
export interface SessionItem {
  file: string;   // jsonl 文件名
  name: string;   // 会话显示名
  mtime: number;  // 修改时间(ms)
}

/** 迁移忽略规则文件(全局配置,类似 .gitignore:每行一项,# 开头为注释) */
const IGNORE_FILE = path.join(emHome(), "migration-ignore");

/** 默认忽略规则模板(首次生成写入;用户可编辑内置项;恢复默认也用它)。
    覆盖常见框架/语言排除项,按需保留或删除 */
export const DEFAULT_IGNORE_CONTENT = `# 迁移忽略项（类似 .gitignore）：每行一个文件/文件夹路径，# 开头为注释
# 支持 * 通配符（如 *.log 匹配任意 .log 文件）
# 迁移扫描时默认不勾选；迁移弹窗内仍可手动勾选；修改保存后下次扫描生效

# ── 通用：版本控制与工具目录 ──
.git
.idea
.vscode
.codegraph
.DS_Store
Thumbs.db

# ── 通用：构建产物与缓存 ──
node_modules
dist
build
temp
coverage
.eslintcache
*.tsbuildinfo

# ── 日志与临时文件 ──
*.log
*.tmp
*.swp
*~

# ── 压缩包与二进制 ──
*.apk
*.exe
*.dmg
*.zip
*.iml
*.rar
*.7z

# ── 敏感文件（默认不迁移，需要时手动勾选） ──
.env
.env.local
.env.*.local
*.pem
*.key

# ── 前端（React/Vue/Next/Vite 等） ──
.next
.nuxt
.vite
out
npm-debug.log*

# ── Python ──
__pycache__
*.pyc
.venv
venv
.pytest_cache
.mypy_cache
.ruff_cache

# ── Java / JVM ──
target
.gradle
out
*.class

# ── Go ──
bin
*.test

# ── Rust ──
target

# ── Flutter / Dart ──
.dart_tool
.packages
.flutter-plugins
.flutter-plugins-dependencies
windows/flutter/ephemeral
android/local.properties

# ── 移动端（iOS/Android） ──
Pods
DerivedData
*.ipa

# ── Momentum 运行时数据（本机特有/可重建，不随项目迁移；run.json/issues.json/escalation.json 等项目资产保留） ──
.momentum/shell-logs
.momentum/templates
.momentum/brand-tokens
group-sessions
group-sessions.json

# ── Momentum 项目本身（Electron 构建产物与临时文件，均可重建） ──
dist-electron
temp
`;

/** 规则匹配:精确 / * 通配符(转正则) / 多段路径前缀 / 单段目录或文件任意层级(gitignore 语义) */
function matchRule(rel: string, rule: string): boolean {
  if (rel === rule) return true;
  if (rule.includes("*")) {
    const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^${rule.split("*").map(esc).join(".*")}$`);
    return re.test(rel);
  }
  if (rule.includes("/")) {
    // 多段路径:目录前缀匹配(如 .momentum/shell-logs 匹配其内部全部)
    return rel.startsWith(rule + "/") || rel.endsWith(rule);
  }
  // 单段:任意层级的同名目录或文件(如 dist、node_modules 出现在子目录也排除)
  return rel.split("/").includes(rule) || rel.endsWith(rule);
}

/** 读取忽略规则文件原始内容(不存在 → 生成默认模板并写入) */
export function readIgnoreFileRaw(): string {
  try {
    return fs.readFileSync(IGNORE_FILE, "utf-8");
  } catch {
    try {
      fs.mkdirSync(path.dirname(IGNORE_FILE), { recursive: true });
      fs.writeFileSync(IGNORE_FILE, DEFAULT_IGNORE_CONTENT);
    } catch { /* 写入失败则返回模板 */ }
    return DEFAULT_IGNORE_CONTENT;
  }
}

/** 保存忽略规则文件(全量覆盖) */
export function saveIgnoreFileRaw(content: string): void {
  fs.mkdirSync(path.dirname(IGNORE_FILE), { recursive: true });
  fs.writeFileSync(IGNORE_FILE, content.endsWith("\n") ? content : content + "\n");
}

/** 从原始内容解析规则(忽略空行/注释) */
function parseIgnoreRules(content: string): string[] {
  return content.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/** 扫描结果:待传文件(含排除标记) + 全部主会话(不含 subagents/) */
export interface ScanResult {
  files: ScanFileItem[];
  sessions: SessionItem[];
  /** 未排除文件总大小(byte) */
  totalSize: number;
  excludedCount: number;
}

/** 从 jsonl 提取会话名(session_info.name)——取最后一个(最近会话名)。
    session_info 在文件中部(每次会话段开头),读前 1MB 覆盖绝大多数;找不到回退空 */
function extractSessionName(filePath: string): string {
  try {
    const fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(1024 * 1024);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    let last = "";
    for (const line of buf.subarray(0, n).toString("utf-8").split("\n")) {
      try {
        const obj = JSON.parse(line) as { type?: string; name?: string };
        if (obj?.type === "session_info" && typeof obj.name === "string" && obj.name) last = obj.name;
      } catch { /* 跳过非 JSON 行 */ }
    }
    return last;
  } catch { /* 提取失败,回退文件名 */ }
  return "";
}

// ── 类型 ──
export interface MigrationManifest {
  fromName: string;          // 发送端设备名
  projectName: string;       // 项目名
  /** 发送端项目绝对路径(迁移通知模板引用旧路径) */
  originPath: string;
  zipName: string;           // zip 文件名
  zipSize: number;           // zip 字节数
  zipSha256: string;         // zip 哈希(接收端校验)
  /** 项目文件预期数(接收端解压后对比,完整性校验) */
  fileCount: number;
  /** 会话 jsonl 文件名列表(接收端必须全部恢复成功) */
  sessionFiles: string[];
  createdAt: number;
}

interface PendingTransfer {
  transferId: string;
  fromName: string;
  /** 发送端设备 ID(回执/拒绝用) */
  peerId: string;
  manifest: MigrationManifest;
  /** zip 分块缓存 */
  chunks: Buffer[];
  receivedBytes: number;
  /** 用户确认后的目标路径(acceptTransfer 时设置) */
  targetPath: string;
  /** transfer-complete 已到达但用户尚未确认(两阶段握手:等 accept 时落位) */
  completeArrived?: boolean;
}

class MigrationService extends EventEmitter {
  private pending = new Map<string, PendingTransfer>();
  /** 发送端记录绑定目标设备；终态回执后移除，避免重复回执与记录堆积。 */
  private sentTransfers = new Map<string, { peerId: string; manifest: MigrationManifest; projectPath: string }>();
  /** 发送端两阶段握手:transferId → 等待 accept/reject 的 resolver */
  private acceptWaiters = new Map<string, { peerId: string; resolve: (v: "accepted" | "rejected" | "timeout") => void; timer: NodeJS.Timeout }>();
  private nextId = 0;

  constructor() {
    super();
    networkService.on("migration-message", (req: { peerId: string; msg: Record<string, unknown> }) => {
      void this.handleProtocolMessage(req.peerId, req.msg).catch((e: unknown) => {
        const reason = e instanceof Error ? e.message : String(e);
        const type = String(req.msg?.type ?? "");
        const transferId = typeof req.msg?.transferId === "string" ? req.msg.transferId : undefined;
        console.error(`[migration] 迁移消息处理失败 peer=${req.peerId} type=${type}:`, reason);
        // 接收侧消息失败:清理 pending 并回「transfer-failed」给发送端——否则发送端等
        // accept/done 回执会永久挂起(30s 超时是最后兜底)。回执方式与 restoreTransfer
        // 的已知失败路径一致,发送端收到后其前端展示失败回执。
        if (transferId && (type === "transfer-request" || type === "transfer-chunk" || type === "transfer-complete")) {
          if (this.pending.get(transferId)?.peerId === req.peerId && this.pending.delete(transferId)) {
            broadcast("migration:failed", { transferId, failures: [reason] });
          }
          networkService.sendToDevice(req.peerId, { type: "transfer-failed", transferId, failures: [reason] });
          return;
        }
        // 对端回执(本机为发送侧)处理失败 → 以失败收尾本机侧,避免发送进度卡在等待态
        if (transferId && this.sentTransfers.get(transferId)?.peerId === req.peerId) {
          this.emit("failed", {
            peerId: req.peerId,
            projectPath: this.sentTransfers.get(transferId)?.projectPath,
            failures: [`处理对端消息失败(${type}): ${reason}`],
          });
          this.sentTransfers.delete(transferId);
        }
      });
    });
  }

  // ── 统一扫描(单一实现,MCP 与手动入口共用) ──

  /** 扫描项目:按全局忽略规则(内置默认 + 用户编辑)收集全部文件(带 excluded 标记) + 全部主会话 jsonl(含名称/时间,不含 subagents/) */
  scanProject(projectPath: string): ScanResult {
    const root = path.resolve(projectPath);
    const canonicalRoot = fs.realpathSync(root);
    const dataDir = fs.realpathSync(emHome());
    const sessionRoot = path.dirname(getPiSessionDirectoryPath(root));
    const inside = (parent: string, dir: string) => {
      const relative = path.relative(parent, dir);
      return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
    };
    if ([dataDir, sessionRoot].some(dir => inside(dir, canonicalRoot) || inside(canonicalRoot, dir))) {
      throw new Error("Project export cannot include host session or configuration storage");
    }
    const files: ScanFileItem[] = [];
    const ignoreRules = parseIgnoreRules(readIgnoreFileRaw());
    const isExcluded = (rel: string): boolean =>
      ignoreRules.some((x) => matchRule(rel, x));
    const walk = (dir: string, prefix: string): void => {
      let entries: fs.Dirent[];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        if (!prefix && e.name.toLowerCase() === sessionPrefix.slice(0, -1)) continue;
        const excluded = isExcluded(rel);
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          walk(full, rel);
        } else if (e.isFile()) {
          let size = 0;
          try { size = fs.statSync(full).size; } catch { /* 跳过不可读文件 */ }
          files.push({ relPath: rel, absPath: full, size, excluded });
        }
      }
    };
    walk(root, "");
    const sessions: SessionItem[] = inspectProjectHistory({ projectPath: root }).owned.map(owner => ({
      file: path.basename(owner.file), name: extractSessionName(owner.file) || path.basename(owner.file), mtime: fs.lstatSync(owner.file).mtimeMs,
    })).sort((a, b) => b.mtime - a.mtime);
    const noneExcluded = files.filter((f) => !f.excluded);
    return {
      files,
      sessions,
      totalSize: noneExcluded.reduce((s, f) => s + f.size, 0),
      excludedCount: files.length - noneExcluded.length,
    };
  }

  // ── 发送端 ──

  /** 统一入口:扫描 → 按选中清单打包 zip → 两阶段握手 → 分块传输。
      selection 缺省时全量(排除规则内仍打包,保持向后兼容)。
      MCP 工具与手动入口都调此方法(不分开写) */
  async prepareAndTransfer(
    projectPath: string,
    deviceId: string,
    selection?: { files: string[]; sessions: string[] },
  ): Promise<{ ok: boolean; transferId?: string; error?: string }> {
    const peer = networkService.listPaired().find((p) => p.id === deviceId);
    if (!peer?.online) return { ok: false, error: "目标设备不在线" };

    // 1. 统一扫描 + 按选中清单过滤
    this.emit("send-progress", { transferId: "", sent: 0, total: 0, phase: "scanning" });
    let scan: ScanResult;
    try { await ensureSessionManagerClass(); scan = this.scanProject(projectPath); }
    catch (e) { return { ok: false, error: `无法核验项目会话：${(e as Error).message}` }; }
    const selectedFiles = selection
      ? scan.files.filter((f) => selection.files.includes(f.relPath))
      : scan.files;
    const selectedSessions = selection
      ? scan.sessions.filter((s) => selection.sessions.includes(s.file))
      : scan.sessions;
    if (selectedFiles.length === 0 && selectedSessions.length === 0) return { ok: false, error: "未选择可迁移文件——请确认勾选内容" };

    // 2. 打包 zip(仅选中文件 + 选中会话,前缀 .momentum-session/ 区分,接收端识别)
    const transferId = `t${Date.now()}-${this.nextId++}`;
    const projectName = path.basename(path.resolve(projectPath));
    // win 文件系统不允许 \/:*?"<>| —— zip 文件名需 sanitize(与接收端 safeName 同一规则)
    const safeName = projectName.replace(/[\\/:*?"<>|]/g, "_").trim() || "migrated-project";
    const zipName = `${safeName}-${transferId}.zip`;
    const zipPath = path.join(MIGRATION_CACHE_DIR, zipName);
    const snapshots: Array<{ name: string; data: Buffer }> = [];
    try {
      const history = inspectProjectHistory({ projectPath: path.resolve(projectPath) });
      if (!selection && history.unknown.length) throw new Error("Session ownership incomplete");
      if (selection && new Set(selection.sessions).size !== selectedSessions.length) throw new Error("Selected session missing or not owned");
      const byName = new Map(history.owned.map(owner => [path.basename(owner.file), owner]));
      let bytes = 0;
      for (const { file } of selectedSessions) {
        const owner = byName.get(file);
        if (!owner || !simpleName(file)) throw new Error("Selected session missing or not owned");
        bytes += fs.lstatSync(owner.file).size;
        if (bytes > MAX_TRANSFER_SIZE) throw new Error("Session data exceeds transfer size");
        snapshots.push({ name: file, data: snapshotSession(owner) });
      }
    } catch (e) {
      return { ok: false, error: `会话记录无法安全打包：${(e as Error).message}` };
    }
    this.emit("send-progress", { transferId, sent: 0, total: 0, phase: "packing" });
    try {
      fs.mkdirSync(MIGRATION_CACHE_DIR, { recursive: true });
      await this.buildZip(selectedFiles, snapshots, zipPath);
    } catch (e) {
      return { ok: false, error: `打包失败: ${(e as Error).message}` };
    }
    const zipSize = fs.statSync(zipPath).size;
    if (zipSize > MAX_TRANSFER_SIZE) {
      fs.rmSync(zipPath, { force: true });
      return { ok: false, error: "传输内容过大" };
    }
    const zipSha256 = this.sha256File(zipPath);

    const manifest: MigrationManifest = {
      fromName: networkService.getSelf().name,
      projectName,
      originPath: path.resolve(projectPath),
      zipName,
      zipSize,
      zipSha256,
      fileCount: selectedFiles.length,
      sessionFiles: selectedSessions.map((s) => s.file),
      createdAt: Date.now(),
    };

    // 3. 两阶段握手(等接收端确认)
    this.sentTransfers.set(transferId, { peerId: deviceId, manifest, projectPath });
    const ok = networkService.sendToDevice(deviceId, { type: "transfer-request", transferId, manifest });
    if (!ok) {
      this.sentTransfers.delete(transferId);
      fs.rmSync(zipPath, { force: true });
      return { ok: false, error: "发送失败(连接已断开)" };
    }
    this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "waiting" });
    const accepted = await this.waitAccept(transferId, deviceId);
    if (accepted === "rejected") {
      this.sentTransfers.delete(transferId);
      fs.rmSync(zipPath, { force: true });
      this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "rejected" });
      return { ok: false, error: "对方拒绝了迁移" };
    }
    if (accepted !== "accepted") {
      this.sentTransfers.delete(transferId);
      fs.rmSync(zipPath, { force: true });
      this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "timeout" });
      return { ok: false, error: "等待对方确认超时" };
    }

    // 4. 分块传输 zip(单文件,索引简单)
    this.emit("send-progress", { transferId, sent: 0, total: zipSize, phase: "transferring" });
    const buf = fs.readFileSync(zipPath);
    const totalChunks = Math.max(1, Math.ceil(buf.length / CHUNK_SIZE));
    for (let c = 0; c < totalChunks; c++) {
      const chunk = buf.subarray(c * CHUNK_SIZE, (c + 1) * CHUNK_SIZE);
      const ok2 = networkService.sendToDevice(deviceId, {
        type: "transfer-chunk",
        transferId,
        index: c,
        total: totalChunks,
        data: chunk.toString("base64"),
      });
      if (!ok2) {
        this.sentTransfers.delete(transferId);
        fs.rmSync(zipPath, { force: true });
        return { ok: false, error: "传输中断(连接断开)" };
      }
      if (c % 8 === 0 || c === totalChunks - 1) {
        this.emit("send-progress", { transferId, sent: (c + 1) * CHUNK_SIZE, total: zipSize, phase: "transferring" });
      }
    }
    // 传输完成:发送端临时 zip 删除(接收端恢复完成后会回执)
    fs.rmSync(zipPath, { force: true });
    networkService.sendToDevice(deviceId, { type: "transfer-complete", transferId });
    this.emit("send-progress", { transferId, sent: zipSize, total: zipSize, phase: "sent" });
    return { ok: true, transferId };
  }

  /** 打包 zip:选中的项目文件(相对项目根) + 选中的会话文件(前缀 .momentum-session/) */
  private buildZip(files: ScanFileItem[], sessions: Array<{ name: string; data: Buffer }>, zipPath: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const output = fs.createWriteStream(zipPath, { flags: "wx" });
      const archive = new ZipArchive({ zlib: { level: 6 } });
      output.on("close", () => resolve());
      output.on("error", reject);
      archive.on("error", (e?: Error) => reject(e ?? new Error("zip 打包失败")));
      archive.pipe(output);
      // 项目文件:相对项目根
      for (const f of files) {
        archive.file(f.absPath, { name: f.relPath });
      }
      // 会话使用已通过归属检查的字节快照，而非让归档器稍后再按路径打开。
      for (const { name, data } of sessions) archive.append(data, { name: sessionPrefix + name });
      void archive.finalize().catch(reject);
    });
  }

  // ── 接收端 ──

  private async handleProtocolMessage(peerId: string, msg: Record<string, unknown>): Promise<void> {
    switch (msg.type) {
      case "transfer-request":
        // Identity comes from the authenticated channel, never from the peer's payload.
        await this.handleTransferRequest({ ...msg, fromId: peerId });
        break;
      case "transfer-chunk":
        this.handleChunk(peerId, msg);
        break;
      case "transfer-complete":
        await this.completeTransfer(peerId, msg);
        break;
      case "transfer-accept":
        this.resolveAccept(peerId, msg.transferId as string, "accepted");
        break;
      case "transfer-reject":
        this.resolveAccept(peerId, msg.transferId as string, "rejected");
        break;
      case "transfer-done": {
        // 发送端收到回执 → 完整性确认(双重确认,接收端异常会带 failed 而非 done):
        // ① 恢复文件数 === 发送文件数 ② 声明的会话必须全部恢复成功
        const rec = this.sentTransfers.get(msg.transferId as string);
        if (!rec || rec.peerId !== peerId) return;
        this.sentTransfers.delete(msg.transferId as string);
        const m = rec.manifest;
        const restoredCount = Number(msg.restoredCount ?? -1);
        const sessionRestoredCount = Number(msg.sessionRestoredCount ?? -1);
        const countOk = restoredCount === m.fileCount;
        const sessionOk = m.sessionFiles.length === 0 || sessionRestoredCount === m.sessionFiles.length;
        if (!(countOk && sessionOk)) {
          // 完整性不一致 → 按失败处理
          const why = !countOk ? `文件数不匹配(回执 ${restoredCount}/${m.fileCount})` : `会话未全部恢复(${sessionRestoredCount}/${m.sessionFiles.length})`;
          this.emit("failed", { peerId, projectPath: rec.projectPath, failures: [`接收端完整性校验未通过: ${why}`] });
          break;
        }
        this.emit("done", { ...msg, peerId, projectPath: rec.projectPath });
        break;
      }
      case "transfer-failed": {
        const rec = this.sentTransfers.get(msg.transferId as string);
        if (!rec || rec.peerId !== peerId) return;
        this.sentTransfers.delete(msg.transferId as string);
        this.resolveAccept(peerId, msg.transferId as string, "rejected");
        this.emit("failed", { ...msg, peerId, projectPath: rec.projectPath });
        break;
      }
      default:
        this.emit("message", { peerId, msg });
    }
  }

  private resolveAccept(peerId: string, transferId: string, result: "accepted" | "rejected"): void {
    const w = this.acceptWaiters.get(transferId);
    if (!w || w.peerId !== peerId) return;
    clearTimeout(w.timer);
    this.acceptWaiters.delete(transferId);
    w.resolve(result);
  }

  private waitAccept(transferId: string, peerId: string): Promise<"accepted" | "rejected" | "timeout"> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.acceptWaiters.delete(transferId);
        resolve("timeout");
      }, 30_000);
      this.acceptWaiters.set(transferId, { peerId, resolve, timer });
    });
  }

  private async handleTransferRequest(req: { fromId: string; fromName?: string; transferId?: string; manifest?: MigrationManifest }): Promise<void> {
    if (!req.transferId || !req.manifest || this.pending.has(req.transferId)) return;
    this.pending.set(req.transferId, {
      transferId: req.transferId,
      fromName: req.manifest.fromName ?? req.fromName ?? "未知设备",
      peerId: req.fromId,
      manifest: req.manifest,
      chunks: [],
      receivedBytes: 0,
      targetPath: "",
    });
    broadcast("migration:incoming", {
      transferId: req.transferId,
      fromName: req.manifest.fromName ?? req.fromName,
      projectName: req.manifest.projectName,
      fileCount: 1, // zip 单文件
      totalSize: req.manifest.zipSize,
      sessionCount: req.manifest.sessionFiles?.length ?? 0,
    });
  }

  /** 前端弹窗:用户确认接收 + 选择项目父文件夹(落位 = 父 + 项目名,自动创建) */
  async acceptTransfer(transferId: string, parentPath: string): Promise<{ ok: boolean; error?: string }> {
    const t = this.pending.get(transferId);
    if (!t) return { ok: false, error: "迁移请求不存在或已过期" };
    const safeName = t.manifest.projectName.replace(/[\\/:*?"<>|]/g, "_").trim() || "migrated-project";
    if (!simpleName(safeName)) return { ok: false, error: "目标项目文件夹名称无效" };
    const targetPath = path.resolve(parentPath, safeName);
    if (fs.lstatSync(targetPath, { throwIfNoEntry: false })) return { ok: false, error: "目标项目文件夹已存在" };
    t.targetPath = targetPath;
    networkService.sendToDevice(t.peerId, { type: "transfer-accept", transferId });
    if (t.completeArrived) {
      await this.restoreTransfer(t);
    }
    return { ok: true };
  }

  rejectTransfer(transferId: string): void {
    const t = this.pending.get(transferId);
    if (t) networkService.sendToDevice(t.peerId, { type: "transfer-reject", transferId });
    this.pending.delete(transferId);
  }

  handleChunk(peerId: string, msg: { transferId?: string; index?: number; data?: string }): void {
    const t = this.pending.get(msg.transferId ?? "");
    if (!t || t.peerId !== peerId) return;
    t.chunks[msg.index ?? 0] = Buffer.from(msg.data ?? "", "base64");
    t.receivedBytes += t.chunks[msg.index ?? 0]!.length;
    broadcast("migration:progress", { transferId: msg.transferId, received: t.receivedBytes });
  }

  /** 传输完成 → zip 校验 → 缓存目录 → 解压落位 → 会话恢复 → 注入消息 + 回执 → 删缓存包 */
  async completeTransfer(peerId: string, msg: { transferId?: string }): Promise<void> {
    const transferId = msg.transferId ?? "";
    const t = this.pending.get(transferId);
    if (!t || t.peerId !== peerId) return;
    if (!t.targetPath) {
      t.completeArrived = true;
      return; // 用户还没确认,等 acceptTransfer 时落位
    }
    await this.restoreTransfer(t);
  }

  /** 落位执行:校验 zip → 缓存目录 → 解压 → 会话恢复 → 注入系统消息 + 回执 → 删缓存包 */
  private async restoreTransfer(t: PendingTransfer): Promise<void> {
    const transferId = t.transferId;
    this.pending.delete(transferId);

    // 1. 拼接 zip 分块 + 校验哈希
    broadcast("migration:stage", { transferId, stage: "verify" });
    const zipBuf = Buffer.concat(t.chunks.filter(Boolean));
    if (this.sha256(zipBuf) !== t.manifest.zipSha256) {
      broadcast("migration:failed", { transferId, failures: ["zip 校验失败"] });
      networkService.sendToDevice(t.peerId, { type: "transfer-failed", transferId, failures: ["zip 校验失败"] });
      return;
    }

    // 2. 写入 EM 缓存目录(恢复成功才删)
    let incoming: Array<{ name: string; id: string; content: string }>;
    try {
      if (!simpleName(t.manifest.zipName) || !t.manifest.zipName.endsWith(".zip")) throw new Error("Invalid archive name");
      incoming = await this.inspectIncomingSessions(zipBuf, t.manifest, t.targetPath);
    } catch (e) {
      const failures = [`无法验证迁入会话：${(e as Error).message}`];
      broadcast("migration:failed", { transferId, failures });
      networkService.sendToDevice(t.peerId, { type: "transfer-failed", transferId, failures });
      return;
    }
    const cacheZip = path.join(MIGRATION_CACHE_DIR, t.manifest.zipName);
    try {
      fs.mkdirSync(MIGRATION_CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheZip, zipBuf, { flag: "wx", mode: 0o600 });
    } catch (e) {
      broadcast("migration:failed", { transferId, failures: [`缓存写入失败: ${(e as Error).message}`] });
      networkService.sendToDevice(t.peerId, { type: "transfer-failed", transferId, failures: ["缓存写入失败"] });
      return;
    }

    // 3. 解压到项目目录(zip 内部路径安全:跳过绝对路径/穿越条目)
    broadcast("migration:stage", { transferId, stage: "extract" });
    const extractFailures: string[] = [];
    let extractedCount = 0;
    try {
      fs.mkdirSync(t.targetPath);
      extractedCount = await this.extractZip(cacheZip, t.targetPath, extractFailures);
    } catch (e) {
      extractFailures.push(`解压失败: ${(e as Error).message}`);
    }
    // 完整性:解压文件数必须等于 manifest 预期数(多/少都异常)
    if (extractedCount !== t.manifest.fileCount) {
      extractFailures.push(`项目文件数不匹配: 预期 ${t.manifest.fileCount} 个,实际解压 ${extractedCount} 个`);
    }

    // 4. 会话恢复:从 zip 的 .momentum-session/ 里恢复(若 zip 内有)
    broadcast("migration:stage", { transferId, stage: "session" });
    let sessionRestoredCount = 0;
    try {
      if (extractFailures.length === 0) sessionRestoredCount = this.restoreVerifiedSessions(t.targetPath, incoming);
    } catch (e) {
      console.error("[migration] 会话恢复失败:", (e as Error).message);
    }
    // 完整性:zip 里声明了会话但恢复数量不符 → 解包失败
    if (sessionRestoredCount !== incoming.length) {
      extractFailures.push(`会话恢复不完整: 预期 ${t.manifest.sessionFiles.length} 个,实际恢复 ${sessionRestoredCount} 个`);
    }

    if (extractFailures.length > 0) {
      // 解压失败:保留缓存包供排查
      broadcast("migration:failed", { transferId, failures: extractFailures });
      networkService.sendToDevice(t.peerId, { type: "transfer-failed", transferId, failures: extractFailures });
      return;
    }

    // 5. 全部成功 → 删除缓存 zip
    fs.rmSync(cacheZip, { force: true });
    broadcast("migration:stage", { transferId, stage: "done", sessionRestoredCount });

    // 6. 通知前端(展示迁移完成卡片 + 复制模板文案) + 回执
    this.emit("completed", {
      transferId,
      projectName: t.manifest.projectName,
      projectPath: t.targetPath,
      originPath: t.manifest.originPath,
      fromName: t.fromName,
      sessionRestoredCount,
    });
    // 回执带完整性数据:发送端据此确认恢复成功(文件数 + 会话恢复数量)
    networkService.sendToDevice(t.peerId, {
      type: "transfer-done",
      transferId,
      projectPath: t.targetPath,
      projectName: t.manifest.projectName,
      restoredCount: extractedCount,
      sessionRestoredCount,
    });
  }

  /** 解压 zip 到目标目录(路径安全:拒绝绝对路径/../ 穿越条目)。返回解压的项目文件数 */
  private async extractZip(zipPath: string, targetDir: string, failures: string[]): Promise<number> {
    let fileCount = 0;
    const writes: Promise<void>[] = [];
    await new Promise<void>((resolve, reject) => {
      fs.createReadStream(zipPath)
        .on("error", reject)
        .pipe(unzipper.Parse())
        .on("entry", (entry: ZipEntry) => {
          const rel = entry.path.replace(/\\/g, "/");
          // 跳过 .momentum-session/(会话单独恢复)与非法路径
          if (rel.toLowerCase().startsWith(sessionPrefix)) {
            entry.autodrain();
            return;
          }
          if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel) || rel.includes(":") || rel.includes("..")) {
            entry.autodrain();
            failures.push(`非法路径: ${rel}`);
            return;
          }
          const dest = path.join(targetDir, rel);
          if (entry.type === "Directory") {
            fs.mkdirSync(dest, { recursive: true });
            entry.autodrain();
            return;
          }
          fileCount++;
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          writes.push(pipeline(entry, fs.createWriteStream(dest, { flags: "wx" }))
            .catch(error => { failures.push(`项目文件写入失败: ${(error as Error).message}`); }));
        })
        .on("error", (e) => reject(e))
        .on("close", () => resolve());
    });
    await Promise.all(writes);
    return fileCount;
  }

  /** 先核验全部会话条目，只接受清单列出的主会话，不从 zip 路径推断身份。 */
  private async inspectIncomingSessions(zip: Buffer, manifest: MigrationManifest, projectPath: string) {
    const expected = new Set(manifest.sessionFiles.map(sessionIdKey));
    if (expected.size !== manifest.sessionFiles.length || manifest.sessionFiles.some(name => !simpleName(name) || !name.endsWith(".jsonl"))) {
      throw new Error("Invalid session manifest");
    }
    const archive = await unzipper.Open.buffer(zip);
    const records: Array<{ name: string; id: string; content: string }> = [];
    const ids = new Set<string>();
    let bytes = 0;
    for (const entry of archive.files) {
      const rel = entry.path.replace(/\\/g, "/");
      if (!rel.toLowerCase().startsWith(sessionPrefix)) continue;
      const name = rel.slice(sessionPrefix.length);
      if (rel !== sessionPrefix + name || !simpleName(name) || entry.type !== "File" || !expected.delete(sessionIdKey(name))) {
        throw new Error("Unexpected session archive entry");
      }
      bytes += entry.uncompressedSize;
      if (bytes > MAX_TRANSFER_SIZE) throw new Error("Session data exceeds transfer size");
      const content = (await entry.buffer()).toString("utf8");
      const header = parseSessionOwnershipHeader(content, true);
      const origin = manifest.originPath;
      const rules = /^[A-Za-z]:[\\/]|^\\\\/u.test(origin) ? path.win32 : path.posix;
      if (!header?.cwd || !rules.isAbsolute(origin) || !rules.isAbsolute(header.cwd) || rules.relative(origin, header.cwd) !== "" || ids.has(sessionIdKey(header.id))) {
        throw new Error("Session source identity does not match the archive");
      }
      ids.add(sessionIdKey(header.id));
      records.push({ name, id: header.id, content });
    }
    if (expected.size) throw new Error("Session archive entries are missing");
    if (records.length) {
      await ensureSessionManagerClass();
      this.checkIncomingDestination(projectPath, records);
    }
    return records;
  }

  private checkIncomingDestination(projectPath: string, records: Array<{ name: string; id: string }>) {
    const dir = getPiSessionDirectoryPath(projectPath);
    journalEntries(path.dirname(dir));
    journalEntries(dir);
    for (const { name, id } of records) {
      if (fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })) throw new Error("Session file already exists");
      assertSessionIdAvailable(projectPath, id);
    }
  }

  private restoreVerifiedSessions(projectPath: string, records: Array<{ name: string; id: string; content: string }>): number {
    if (!records.length) return 0;
    this.checkIncomingDestination(projectPath, records);
    const dir = getPiSessionDir(projectPath);
    const written: string[] = [];
    try {
      for (const { name, content } of records) {
        // 迁入会话不继承这台机上可能残留的旧 ID 权限、草稿或标题记录。
        const id = crypto.randomUUID();
        assertSessionIdAvailable(projectPath, id);
        const file = path.join(dir, name);
        const data = rewriteSessionLocation(content, projectPath, undefined, id);
        const fd = fs.openSync(file, "wx", 0o600);
        written.push(file);
        try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
      }
      return written.length;
    } catch (error) {
      for (const file of written) fs.rmSync(file, { force: true });
      throw error;
    }
  }

  // ── 辅助 ──

  private sha256File(filePath: string): string {
    return this.sha256(fs.readFileSync(filePath));
  }

  private sha256(buf: Buffer): string {
    return crypto.createHash("sha256").update(buf).digest("hex");
  }
}

/** 单例 */
export const migrationService = new MigrationService();
