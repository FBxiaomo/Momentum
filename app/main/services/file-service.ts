import fs from "fs";
import { isUtf8 } from "node:buffer";
import { isProjectDocument, PROJECT_DOCUMENT_MAX_BYTES } from "../../shared/file-read";
import type { AttachmentPreview } from "../../shared/attachment-preview";
import { extractDocumentText } from "./doc-extract";
import {createHash} from "node:crypto";
import {markProjectRuleChanged} from "./project-rule-files";
import {getFileMutationQueueFn} from "./pi-sdk";
import path from "path";
import { resolveHome, emHome } from "../utils/paths";
import type { FileReadResult, FileWriteResult } from "../../shared/file-read";
import { CONVERSATION_CONFIG_FILE } from "../../shared/collaboration";
import { canonicalPolicyPath, isWithin, pathHitsAny, protectedCredentialPaths, protectedWriteRoots } from "./permission/access-policy";

interface FileNode {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: FileNode[];
}

/** 树遍历的排除项。模块级常量：原先每次递归都重建一个 Set（本项目 697 个目录就是 697 个）。 */
const TREE_EXCLUDE = new Set([".git", "node_modules", ".DS_Store", "dist", "temp"]);

/**
 * 单次遍历的节点上限。
 *
 * 没有上限时，monorepo 十万级文件会生成几十 MB JSON 走 IPC + 结构化克隆——
 * 那不是"卡一下"而是界面直接卡死。超限即停止递归并回报 truncated，由前端提示。
 */
const TREE_NODE_LIMIT = 5000;
const contentHash = (content: string | Buffer): string => createHash("sha256").update(content).digest("hex");

const TREE_READ_CONCURRENCY = 8;

export class FileService {
  private expand(p: string): string {
    return resolveHome(p);
  }

  /**
   * 路径安全校验（强制 baseDir 包含关系——file:* 通道防任意路径读写）。
   *
   * 展开 home、折叠 `..` 并解析已存在祖先的真实路径，再校验系统核心/凭据保护及
   * baseDir 包含关系。工作区内合法的 `a/../b` 不误拒，真正越界仍会被识别。
   */
  isPathSafe(filePath: string, baseDir?: string): boolean {
    if (!filePath) return false;
    if (!baseDir) return false;
    const base = canonicalPolicyPath(this.expand(baseDir), process.cwd());
    const target = canonicalPolicyPath(this.expand(filePath), base);
    if (pathHitsAny(target, [...protectedWriteRoots(), ...protectedCredentialPaths()], base)) return false;
    return isWithin(base, target);
  }

  /**
   * 读取文件树（`file:readTree` 通道）。
   *
   * 两个性能点都踩过（2026-10-30 实测本项目 697 个目录 / 3071 节点）：
   * ① 原先 `fs.readdirSync` 逐层同步递归，主进程被整段占住；
   * ② 更贵的是**每层都做一次路径安全校验**：`isPathSafe` 里两次 `canonicalPolicyPath`
   *    （`existsSync` 循环 + `realpathSync.native`）加两次保护清单构造，697 层实测 239ms，
   *    把一次读树从 ~20ms 拖到 ~222ms。现在只在入口校验一次（见下方论证）。
   */
  async readTree(
    baseDir: string,
    dirPath: string,
    maxDepth = 10,
    /** 节点上限（缺省 TREE_NODE_LIMIT）；参数化的目的是让截断行为可被小规模夹具验证 */
    nodeLimit = TREE_NODE_LIMIT,
  ): Promise<{ nodes: FileNode[]; truncated: boolean }> {
    const expanded = this.expand(dirPath);
    if (!this.isPathSafe(expanded, baseDir)) return { nodes: [], truncated: false };
    // 安全根内仍可能有独立受保护的后代；一次解析保护根并映射回遍历别名，
    // 后续只做轻量路径比较，不恢复逐目录 realpath 的开销。
    const realRoot = canonicalPolicyPath(expanded, this.expand(baseDir));
    const protectedPaths = [...protectedWriteRoots(), ...protectedCredentialPaths()]
      .map(root => canonicalPolicyPath(root, realRoot))
      .filter(root => {
        const relative = path.relative(realRoot, root);
        return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
      })
      .map(root => path.join(expanded, path.relative(realRoot, root)));
    const nodes: FileNode[] = [];
    if (maxDepth <= 0) return { nodes, truncated: false };
    // 全树共享队列。按入队顺序消费每批结果，避免磁盘响应先后改变截断位置。
    const pending = [{ dir: expanded, depth: maxDepth, children: nodes }];
    let remaining = nodeLimit;
    for (let cursor = 0; cursor < pending.length;) {
      if (remaining <= 0) return { nodes, truncated: true };
      const batch = pending.slice(cursor, cursor + TREE_READ_CONCURRENCY);
      cursor += batch.length;
      const results = await Promise.all(batch.map(({ dir }) => this.readTreeDir(dir)));
      for (const [index, entries] of results.entries()) {
        const parent = batch[index];
        for (const entry of entries) {
          if (TREE_EXCLUDE.has(entry.name)) continue;
          const fullPath = path.join(parent.dir, entry.name);
          if (protectedPaths.some(root => isWithin(root, fullPath))) continue;
          if (remaining <= 0) return { nodes, truncated: true };
          remaining--;
          if (entry.isDirectory()) {
            const children: FileNode[] = [];
            parent.children.push({ name: entry.name, path: fullPath, isDirectory: true, children });
            if (parent.depth > 1) pending.push({ dir: fullPath, depth: parent.depth - 1, children });
          } else {
            parent.children.push({ name: entry.name, path: fullPath, isDirectory: false });
          }
        }
      }
    }
    return { nodes, truncated: false };
  }

  private async readTreeDir(dir: string): Promise<fs.Dirent[]> {
    try {
      return await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      // 无权限或遍历中被删的目录按空目录处理，不拖垮整棵树。
      return [];
    }
  }

  /**
   * 读取文本文件内容（file:readContent 通道）。
   *
   * 失败不再返回空串，而是带上原因码：调用方据此给用户一句准确提示——原先「越界」与
   * 「文件不存在」都返回 ""，渲染层无法与空文件区分，表现为空白 tab 且无任何提示。
   * 存在性判定在归属判定之前：链接指向一个已改名/删除的文件时，先说「不在项目内」会掩盖真正的原因。
   * 这会区分越界路径的存在性；本结果只返回本机 UI。若接入模型或远程命令，须先校验归属。
   * baseDir 可为 null（路径不属于任何已登记项目根时，由调用方传入）。
   */
  readContent(baseDir: string | null, filePath: string, textOnly = false): FileReadResult {
    if (!filePath) return { ok: false, reason: "missing" };
    const expanded = this.expand(filePath);
    // throwIfNoEntry：不存在时返回 undefined，不在 existsSync 与 statSync 之间留竞态窗口
    const stat = fs.statSync(expanded, { throwIfNoEntry: false });
    if (!stat?.isFile()) return { ok: false, reason: "missing" };
    if (!this.isPathSafe(filePath, baseDir ?? undefined)) return { ok: false, reason: "outside-project" };
    // A binary payload decoded with replacement characters cannot be safely saved as UTF-8.
    if (textOnly && stat.size > 16 * 1024 * 1024) return { ok: false, reason: "too-large" };
    const content = fs.readFileSync(expanded);
    if (textOnly && (!isUtf8(content) || content.includes(0))) return { ok: false, reason: "unsupported" };
    return { ok: true, content: content.toString("utf8"), hash: contentHash(content) };
  }

  async previewDocument(baseDir: string | null, filePath: string): Promise<AttachmentPreview> {
    const path = this.expand(filePath);
    if (!baseDir || !this.isPathSafe(path, baseDir)) return { kind: "unavailable", reason: "missing" };
    if (!isProjectDocument(path)) return { kind: "unavailable", reason: "unsupported" };
    const stat = fs.lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return { kind: "unavailable", reason: "missing" };
    if (stat.size > PROJECT_DOCUMENT_MAX_BYTES) return { kind: "unavailable", reason: "too-large" };
    const result = await extractDocumentText(path);
    return result?.ok ? { kind: "text", text: result.text, truncated: result.truncated }
      : { kind: "unavailable", reason: "unsupported" };
  }

  private assertContentWriteAllowed(baseDir: string, filePath: string, invalidPathMessage = "无效的文件路径"): void {
    if (!filePath || !this.isPathSafe(filePath, baseDir)) {
      throw new Error(invalidPathMessage);
    }
    if (pathHitsAny(this.expand(filePath), [path.join(emHome(), CONVERSATION_CONFIG_FILE), path.join(emHome(), "system-prompts.json")], this.expand(baseDir))) {
      throw new Error("角色、模式和执行模板请在设置中修改，普通编辑器不能覆盖提示词配置");
    }
  }

  private assertProjectAvailable(baseDir: string, assertCurrentProject?: () => void): void {
    assertCurrentProject?.();
    if (!fs.statSync(this.expand(baseDir), {throwIfNoEntry:false})?.isDirectory()) {
      throw new Error("项目目录已变更或不可用，请重新打开项目后重试");
    }
  }

  async writeContent(baseDir: string, filePath: string, content: string, expectedHash: string, assertCurrentProject?: () => void): Promise<FileWriteResult> {
    this.assertContentWriteAllowed(baseDir, filePath);
    if (typeof expectedHash !== "string" || !/^[a-f0-9]{64}$/.test(expectedHash)) throw new Error("缺少文件读取版本，请重新打开后保存");
    const expanded = this.expand(filePath);
    const queue = await getFileMutationQueueFn();
    return queue(expanded, async () => {
      this.assertProjectAvailable(baseDir, assertCurrentProject);
      this.assertContentWriteAllowed(baseDir, filePath);
      let current: Buffer;
      try { current = fs.readFileSync(expanded); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("文件已变更或删除，请重新打开后保存；当前编辑内容已保留");
        throw error;
      }
      if (contentHash(current) !== expectedHash) throw new Error("文件已被其他窗口或程序修改，请重新打开后核对；当前编辑内容已保留");
      fs.writeFileSync(expanded, content, "utf-8");markProjectRuleChanged(expanded);
      return { hash: contentHash(content) };
    });
  }

  /** 新建文件（已存在时抛错，不覆盖） */
  async createFile(baseDir: string, filePath: string, content = "", assertCurrentProject?: () => void): Promise<void> {
    this.assertContentWriteAllowed(baseDir, filePath);
    const expanded = this.expand(filePath);
    const queue = await getFileMutationQueueFn();
    return queue(expanded, async () => {
      this.assertProjectAvailable(baseDir, assertCurrentProject);
      this.assertContentWriteAllowed(baseDir, filePath);
      fs.mkdirSync(path.dirname(expanded), { recursive: true });
      try { fs.writeFileSync(expanded, content, {encoding: "utf-8", flag: "wx"}); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("文件已存在"); throw error; }
      markProjectRuleChanged(expanded);
    });
  }

  /** 新建文件夹（已存在时抛错，不覆盖） */
  createFolder(baseDir: string, dirPath: string): void {
    this.assertContentWriteAllowed(baseDir, dirPath, "无效的目录路径");
    const expanded = this.expand(dirPath);
    if (fs.existsSync(expanded)) {
      throw new Error("文件夹已存在");
    }
    fs.mkdirSync(expanded, { recursive: true });
  }
}
