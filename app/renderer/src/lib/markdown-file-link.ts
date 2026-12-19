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

  const location = /(?:#L|:)([1-9]\d*)$/i.exec(target);
  if (location) target = target.slice(0, location.index);
  const line = location ? Number(location[1]) : undefined;
  if (line !== undefined && !Number.isSafeInteger(line)) return null;
  if (target.includes("#")) return null;

  try { target = decodeURIComponent(target); }
  catch { /* A literal percent can be part of a Markdown filename. */ }
  if (target.startsWith("\\")) return null;
  target = target.replaceAll("\\", "/");
  if (fileUrl) target = target.replace(/^\/(?=[a-z]:\/)/i, "");
  const withoutDrive = target.replace(/^[a-z]:\//i, "");
  if (!withoutDrive || /^\/\//.test(target) || /[:<>|"*?\p{Cc}\p{Cf}]/u.test(withoutDrive)) return null;
  const path = normalizePath(target);
  if (!path || /^(?:\/|[a-z]:\/)$/i.test(path)) return null;
  return { path, line };
}
