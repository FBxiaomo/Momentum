import { lstat, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import type { GroupFile } from "../../../shared/squad";
import { canonicalPolicyPath, isWithin, protectedTargetsForMode } from "../permission/access-policy";
import type { GroupDirectory } from "./group-workspace";

const preview = /\.(?:html?|png|jpe?g|webp|gif|pdf|txt)$/i;
const page = /\.html?$/i;
const image = /\.(?:png|jpe?g|webp|gif|avif|bmp)$/i;
const output = /\.(?:png|jpe?g|webp|gif|avif|bmp|svg|pdf|docx?|pptx?|xlsx?|csv|txt|md|zip|glb|gltf|obj|mp[34]|wav|webm|mov)$/i;
const omitted = /^(?:\.|_run_check$|node_modules$|__pycache__$|coverage$|vendor$|target$|__tests__$|test-results$)/i;
const sensitive = /(?:^|[._-])(?:auth|secrets?|tokens?|credentials?|passwords?|key|passwd|pem|pfx|keychain|sqlite)(?:$|[._-])/i;
const invalid = /[<>:"|?*\p{Cc}\p{Cf}]|[. ]$|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu;
const maxCards = 6;
function safePart(part: string) {
  return !!part && !omitted.test(part) && !sensitive.test(part) && !invalid.test(part);
}

export function relativeFile(root: string, value: string) {
  if (!value || value.length > 1024 || /^(?:[\\/]{2}|[A-Za-z]:(?![\\/]))/.test(value)) return;
  const local = value.replaceAll("\\", "/").replace(/^\.\//, "");
  if (local.split("/").includes("..")) return;
  const relative = path.isAbsolute(local) ? path.relative(root, local) : local;
  const parts = relative.split(/[\\/]/);
  if (parts.length > 32 || !parts.every(safePart)) return;
  return parts.join("/");
}

// 一次查找只解析一次系统保护清单，避免每个目录、每个候选文件都重复同步访问磁盘。
export function allowedTarget(root: string) {
  const blocked = protectedTargetsForMode("standard", root).map(item => canonicalPolicyPath(item, root))
    .filter(item => isWithin(root, item) || isWithin(item, root));
  return (file: string) => isWithin(root, file) && !blocked.some(item => isWithin(item, file));
}

// 不读取正文。拒绝经过链接的路径以及硬链接文件，点击时再次从消息记录解析和核对。
async function inspect(directory: GroupDirectory, relative: string, allowed: (file: string) => boolean): Promise<GroupFile | undefined> {
  const { path: root, key: workspace } = directory.workspace;
  const absolute = path.resolve(root, relative);
  if (!allowed(absolute)) return;
  try {
    let current = root;
    for (const part of relative.split("/")) {
      current = path.join(current, part);
      const info = await lstat(current);
      if (info.isSymbolicLink() || (current !== absolute && !info.isDirectory())) return;
      if (current === absolute && (!info.isFile() || info.nlink !== 1)) return;
    }
    const resolved = await realpath(absolute);
    if (path.relative(absolute, resolved) || !allowed(resolved)) return;
    const info = await lstat(resolved);
    if (info.isFile() && info.nlink === 1) {
      return { workspace, path: relative, bytes: info.size, previewable: preview.test(relative) };
    }
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
  }
}

export function groupFilesFromPaths(directory: GroupDirectory, paths: string[]): Promise<GroupFile[]> {
  return verifiedFiles(directory, paths, allowedTarget(directory.workspace.path));
}

async function verifiedFiles(directory: GroupDirectory, paths: string[], allowed: (file: string) => boolean) {
  directory.check();
  const files: GroupFile[] = [];
  const seen = new Set<string>();
  for (const value of paths.slice(0, 48)) {
    const relative = relativeFile(directory.workspace.path, value);
    if (!relative) continue;
    const key = process.platform === "win32" ? relative.toLowerCase() : relative;
    if (seen.has(key)) continue;
    seen.add(key);
    const file = await inspect(directory, relative, allowed);
    if (file) files.push(file);
    if (files.length === maxCards) break;
  }
  directory.check();
  return files;
}

function candidates(source: string) {
  const text = source.slice(0, 12000);
  const result: string[] = [];
  if (!/[\r\n]/.test(text) && /\.[a-z\d]{1,10}$/i.test(text)) result.push(text);
  for (const match of text.matchAll(/[`"'“(]([^`"'”()\r\n]{1,512}\.[a-z\d]{1,10})[`"'”)]|(?:^|[\s,，：:])([^\s`"'“”()，,：；。]{1,512}\.[a-z\d]{1,10})(?=$|[\s,，；。？！?!])/gim)) {
    result.push((match[1] ?? match[2])!);
    if (result.length === 16) break;
  }
  return result;
}

// 只在用户主动索取交付物且历史线索不足时查找入口，限制目录、深度及总枚举量。
async function entries(directory: GroupDirectory, allowed: (file: string) => boolean, accept: (file: string) => boolean) {
  const root = directory.workspace.path;
  const folders = [""];
  const matches: string[] = [];
  let budget = 600;
  for (let index = 0; index < folders.length && budget > 0 && matches.length < 16; index++) {
    const folder = folders[index]!;
    const absolute = path.resolve(root, folder);
    try {
      if (!allowed(absolute) || path.relative(absolute, await realpath(absolute))) continue;
      for await (const item of await opendir(absolute)) {
        if (--budget < 0) break;
        if (item.isSymbolicLink() || !safePart(item.name)) continue;
        const relative = folder ? folder + "/" + item.name : item.name;
        if (item.isDirectory() && folders.length < 32 && relative.split("/").length <= 3) folders.push(relative);
        if (item.isFile() && accept(item.name)) {
          matches.push(relative);
          if (matches.length === 16) break;
        }
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error)) throw error;
    }
  }
  const indexes = matches.filter(file => /(?:^|\/)index\.html?$/i.test(file));
  return verifiedFiles(directory, indexes.length ? indexes : matches, allowed);
}

export async function findGroupFiles(directory: GroupDirectory, text: string, hints: string[]): Promise<GroupFile[]> {
  directory.check();
  const allowed = allowedTarget(directory.workspace.path);
  const lookup = (paths: string[]) => verifiedFiles(directory, paths, allowed);
  const paths = hints.slice(0, 40).flatMap(candidates);
  const target = text.trim().replace(/^(?:(?:麻烦你?|帮我|请你?|我要|我想要|发给我|发我|给我|只要|直接|把|再|打开|提供|发送)\s*){1,5}/u, "")
    .replace(/^(?:please\s+)?(?:send|show|share|give|open)(?:\s+me)?\s+(?:the\s+)?/iu, "")
    .replace(/(?:的?(?:链接|路径|文件|地址))?(?:发我|给我|发给我|在哪(?:里)?)?[。.!！？?\s]*$/u, "");
  const requested = candidates(target);
  if (requested.length) {
    const exact = await lookup(requested);
    if (exact.length) return exact;
    const names = requested.filter(item => safePart(item) && !/[\\/]/.test(item)).map(item => item.toLowerCase());
    if (!names.length) return [];
    const matchesName = (file: string) => names.includes(file.toLowerCase());
    const known = await lookup(paths.filter(item => matchesName(path.basename(item.replaceAll("\\", "/")))));
    return known.length ? known : entries(directory, allowed, matchesName);
  }
  if (/截图|图片|渲染图|效果图|\b(?:screenshots?|images?|renders?)\b/iu.test(text)) {
    const known = await lookup(paths.filter(item => image.test(item)));
    return known.length ? known : entries(directory, allowed, name => image.test(name));
  }
  const runnable = /运行|网页|入口|页面|\b(?:run|runnable|page|html|website)\b/iu.test(text);
  const known = await lookup(paths.filter(item => page.test(item) || !runnable && output.test(item)));
  if (known.length) return known.slice(0, 1);
  return entries(directory, allowed, name => page.test(name));
}

export async function resolveGroupFile(directory: GroupDirectory, file: GroupFile) {
  const [current] = await groupFilesFromPaths(directory, [file.path]);
  if (!current || current.path !== file.path || current.workspace !== file.workspace) throw Error("SQUAD_FILE");
  return { absolute: path.join(directory.workspace.path, current.path), previewable: current.previewable };
}
