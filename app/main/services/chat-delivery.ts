import fs from "node:fs";
import path from "node:path";
import { deliveryDocument, type ChatDeliveryAction, type ChatDeliveryFile } from "../../shared/project-deliveries";
import type { FileService } from "./file-service";

/** The root is supplied by the owning window, never by the model. Check again on every click. */
export async function chatDelivery(
  root: string, candidate: string, action: ChatDeliveryAction,
  files: Pick<FileService, "isPathSafe">, shell: Pick<Electron.Shell, "openPath" | "showItemInFolder">,
): Promise<ChatDeliveryFile | null> {
  // Reject URI schemes, UNC/device paths, NTFS streams, control/bidi characters and Windows aliases.
  const local = process.platform === "win32" ? candidate.replace(/^[a-z]:[\\/]/i, "") : candidate;
  if (!deliveryDocument.test(candidate) || /^[\\/]{2}/.test(candidate) || /^\\/.test(candidate)
    || /[:<>|"*?\p{Cc}\p{Cf}]/u.test(local) || local.split(/[\\/]/).some(part =>
      part !== "." && (/[. ]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part)))) return null;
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
  } catch { return null; }
  if (action === "open") {
    if (process.platform !== "win32" && (stat.mode & 0o111)) return null;
    if (await shell.openPath(absolute)) return null;
  } else if (action === "reveal") shell.showItemInFolder(absolute);
  return { path: absolute, relative, name: path.basename(absolute), size: stat.size };
}
