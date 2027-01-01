function normalizePath(path: string): string {
  const root = /^(?:[a-z]:\/|\/)/i.exec(path)?.[0] ?? "";
  const parts: string[] = [];
  for (const part of path.slice(root.length).split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !root) parts.push(part);
  }
  return root + parts.join("/");
}

/** Parse a Markdown destination. Workspace and filesystem checks happen in the main process. */
export function markdownFileLink(href: string): { path: string; line?: number } | null {
  let target = href.trim();
  if (!target || target.length > 4096) return null;
  const fileUrl = /^file:\/\/(?:localhost)?(?=\/)/i.exec(target);
  if (fileUrl) target = target.slice(fileUrl[0].length);
  else if (/^(?:file|https?|ftp|mailto|javascript|vbscript|data|blob):/i.test(target)) return null;

  // 文件名里的 %23 应在拆分锚点之后才解码。编辑器只能定位一行，范围取起始行。
  const hash = target.indexOf("#");
  const fragment = hash < 0 ? "" : target.slice(hash + 1);
  if (hash >= 0) target = target.slice(0, hash);
  const location = /:([1-9]\d*)(?::\d+)?$/.exec(target);
  if (location) target = target.slice(0, location.index);
  const row = /^L([1-9]\d*)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i.exec(fragment)?.[1] ?? location?.[1];
  const line = row ? Number(row) : undefined;
  if (line !== undefined && !Number.isSafeInteger(line)) return null;
  if (hash >= 0 && !line && !/\.[^./\\]+$/.test(target)) return null;

  try { target = decodeURIComponent(target); }
  catch { /* A literal percent can be part of a Markdown filename. */ }
  if (target.startsWith("\\")) return null;
  target = target.replaceAll("\\", "/").replace(/^\/(?=[a-z]:\/)/i, "");
  const withoutDrive = target.replace(/^[a-z]:\//i, "");
  if (!withoutDrive || /^\/\//.test(target) || /[:<>|"*?\p{Cc}\p{Cf}]/u.test(withoutDrive)) return null;
  const path = normalizePath(target);
  if (!path || /^(?:\/|[a-z]:\/)$/i.test(path)) return null;
  return { path, line };
}
