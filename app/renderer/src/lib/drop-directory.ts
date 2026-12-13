/**
 * 窗口拖拽目录判定工具。
 *
 * - dragenter/dragover 阶段：浏览器受安全限制拿不到真实路径，仅能通过 DataTransfer 粗判；
 * - drop 阶段：通过 Electron preload 的 webUtils.getPathForFile 获取真实本地路径，
 *   交由主进程 fs.statSync 精确判断是否为目录，避免把无扩展名普通文件误判为文件夹。
 */

export function hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  return Array.from(dataTransfer.types).includes("Files");
}

/**
 * 粗判当前拖拽负载是否可能包含文件夹（用于控制“松开打开文件夹”提示层显隐）。
 * 当所有拖入项都带有明确 MIME type（如 image/png、application/pdf）时，
 * 返回 false 以免打扰用户在对话区拖入附件。
 */
export function mightContainDirectory(dataTransfer: DataTransfer | null): boolean {
  if (!hasDraggedFiles(dataTransfer)) return false;
  const items = Array.from(dataTransfer!.items);
  if (items.length === 0) return true;
  return items.some((item) => item.kind === "file" && !item.type);
}

/**
 * 从松手后的 File 列表中提取首个存在的本地目录路径。
 * 若全部是普通文件（含无扩展名文件）则返回 undefined。
 */
export async function extractDroppedDirectory(files: readonly File[]): Promise<string | undefined> {
  if (files.length === 0) return undefined;
  const paths = files
    .map((file) => window.electronAPI.file.getPathForFile(file))
    .filter((filePath): filePath is string => Boolean(filePath));
  if (paths.length === 0) return undefined;
  const result = await window.electronAPI.project.inspectDrop(paths);
  return result.directory;
}
