import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isProjectDocument, PROJECT_DOCUMENT_MAX_BYTES } from "../../shared/file-read";
import { isImagePath, PROJECT_IMAGE_MAX_BYTES } from "../../shared/image-files";
import { deliveryDocument, type ChatDeliveryAction, type ChatDeliveryFile } from "../../shared/project-deliveries";
import { isBrowserFileLink, type ChatFileLinkAction, type ChatFileLinkResult } from "../../shared/chat-file-link";
import type { FileService } from "./file-service";

/** The root is supplied by the owning window. Check the current file on every click. */
function validLocalPath(candidate: string) {
  // Reject URI schemes, UNC/device paths, NTFS streams, control/bidi characters and Windows aliases.
  const local = process.platform === "win32" ? candidate.replace(/^[a-z]:[\\/]/i, "") : candidate;
  if (/^[\\/]{2}/.test(candidate) || /^\\/.test(candidate)
    || /[:<>|"*?\p{Cc}\p{Cf}]/u.test(local) || local.split(/[\\/]/).some(part =>
      part !== "." && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)))) return false;
  return true;
}

function inspectWorkspaceFile(root: string, candidate: string, files: Pick<FileService, "isPathSafe">, reportErrors = false) {
  if (!validLocalPath(candidate)) return null;
  const absolute = path.resolve(root, candidate);
  const relative = path.relative(root, absolute);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return null;
  let stat: fs.Stats | undefined;
  try {
    // Refuse junctions and symlinks before following any ancestor to read metadata.
    let cursor = root;
    for (const part of relative.split(path.sep)) {
      cursor = path.join(cursor, part);
      stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink()) return null;
    }
    if (!stat?.isFile() || stat.nlink > 1 || !files.isPathSafe(absolute, root)) return null;
  } catch (error) {
    if (reportErrors) throw error;
    return null;
  }
  return { stat, file: { path: absolute, relative, name: path.basename(absolute), size: stat.size } };
}

export async function chatDelivery(
  root: string, candidate: string, action: ChatDeliveryAction,
  files: Pick<FileService, "isPathSafe">, shell: Pick<Electron.Shell, "openPath" | "showItemInFolder">,
): Promise<ChatDeliveryFile | null> {
  if (!deliveryDocument.test(candidate)) return null;
  const checked = inspectWorkspaceFile(root, candidate, files);
  if (!checked) return null;
  const { stat, file } = checked;
  if (action === "open") {
    if (process.platform !== "win32" && (stat.mode & 0o111)) return null;
    if (await shell.openPath(file.path)) return null;
  } else if (action === "reveal") shell.showItemInFolder(file.path);
  return file;
}

/** 链接和菜单共用文件检查。只有工作区内的默认打开动作能授予预览。 */
export async function handleChatFileClick(
  root: string, candidate: string,
  files: Pick<FileService, "isPathSafe" | "readContent">,
  shell: Pick<Electron.Shell, "openPath" | "showItemInFolder" | "openExternal">,
  action: ChatFileLinkAction = "open",
): Promise<ChatFileLinkResult> {
  const restricted = { kind: "error", reason: "restricted" } as const;
  if (!validLocalPath(candidate) || (action === "browser" && !isBrowserFileLink(candidate))) return restricted;
  const absolute = path.resolve(root, candidate);
  const relative = path.relative(root, absolute);
  const external = relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative);
  try {
    if (!external && action === "open") return openChatFileLink(root, candidate, files, shell, true) ?? restricted;
    if (external && (!path.isAbsolute(candidate) || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(candidate)))) return restricted;
    const checked = inspectWorkspaceFile(external ? path.parse(absolute).root : root, absolute, files, true);
    if (!checked) return restricted;
    if (action === "reveal" || !deliveryDocument.test(absolute)) {
      shell.showItemInFolder(absolute);
      return { kind: "revealed" };
    }
    if (process.platform !== "win32" && (checked.stat.mode & 0o111)) return restricted;
    if (action === "browser") {
      await shell.openExternal(pathToFileURL(absolute).href);
      return { kind: "opened" };
    }
    return await shell.openPath(absolute) ? { kind: "error", reason: "openFailed" } : { kind: "opened" };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "error", reason: "missing" };
    if (code === "EPERM" || code === "EACCES") return { kind: "error", reason: "denied" };
    return { kind: "error", reason: "openFailed" };
  }
}

export function openChatFileLink(
  root: string, candidate: string,
  files: Pick<FileService, "isPathSafe" | "readContent">, shell: Pick<Electron.Shell, "showItemInFolder">,
  reportErrors = false,
): ChatFileLinkResult {
  const checked = inspectWorkspaceFile(root, candidate, files, reportErrors);
  if (!checked) return null;
  const { path: absolute, name, size } = checked.file;
  try {
    const previewable = /\.(?:glb|zip|ppt|xls)$/i.test(absolute) ? false
      : isImagePath(absolute) ? size <= PROJECT_IMAGE_MAX_BYTES
      : isProjectDocument(absolute) ? size <= PROJECT_DOCUMENT_MAX_BYTES
      : files.readContent(root, absolute, true).ok;
    if (previewable) return { kind: "preview", path: absolute, name };
    // Reveal model-supplied binaries without invoking their file associations.
    if (!inspectWorkspaceFile(root, candidate, files)) return null;
    shell.showItemInFolder(absolute);
    return { kind: "revealed" };
  } catch { return null; }
}
