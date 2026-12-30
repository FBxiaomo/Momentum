import { lstat, open, opendir, realpath } from "node:fs/promises";
import path from "node:path";
import type { FindOperations } from "@earendil-works/pi-coding-agent";
import ignore from "ignore";
import { Minimatch } from "minimatch";
import { isWithin } from "../permission/access-policy";
import { allowedTarget } from "./group-delivery";

type Rules = { directory: string; matcher: ReturnType<typeof ignore> };
const maxIgnoreBytes = 256 * 1024;
const tooLarge = () => Error("File search is too broad. Select a smaller directory or a narrower pattern.");
const slash = (name: string) => name.split(path.sep).join("/");

async function info(file: string) {
  try { return await lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

// 不跟随忽略文件的链接，也不把规则正文送进模型。只处理选中目录范围内逐级生效的 .gitignore。
async function withRules(directory: string, parents: Rules[]) {
  const file = path.join(directory, ".gitignore");
  const before = await info(file);
  if (!before?.isFile() || before.nlink !== 1) return parents;
  if (before.size > maxIgnoreBytes) throw tooLarge();
  const handle = await open(file, "r");
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.dev !== before.dev || current.ino !== before.ino ||
        current.size !== before.size || current.nlink !== 1) throw Error("Ignore rules changed. Retry search.");
    const buffer = Buffer.alloc(current.size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== current.size) throw Error("Ignore rules changed. Retry search.");
    const matcher = ignore({ ignorecase: process.platform === "win32" }).add(buffer.toString("utf8", 0, bytesRead));
    return [{ directory, matcher }, ...parents];
  } finally { await handle.close(); }
}

function ignored(rules: Rules[], file: string, directory: boolean) {
  for (const rule of rules) {
    const name = slash(path.relative(rule.directory, file)) + (directory ? "/" : "");
    const result = rule.matcher.test(name);
    if (result.ignored || result.unignored) return result.ignored;
  }
  return false;
}

// 通过 Pi FindOperations 注入纯文件系统检索，保留 SDK 的工具参数、结果截断和取消语义。
// 目录按需打开，先剪去依赖与忽略项，再匹配路径。限制遍历规模，不能把扫描中断报成“无匹配”。
export function localGroupFind(root: string, guard: () => void, full: boolean) {
  const operations: FindOperations = {
    exists: async file => !!await info(file),
    async glob(pattern, cwd, { limit }) {
      guard();
      if (!pattern || pattern.length > 512) throw Error("Use a glob between 1 and 512 characters.");
      const scope = full && !isWithin(root, cwd) ? cwd : root;
      const allowed = allowedTarget(scope);
      if (!allowed(cwd) || path.relative(cwd, await realpath(cwd))) throw Error("Unavailable search directory.");
      const glob = slash(pattern).replace(/^(?:\.\/)+/u, "").replace(/\/\*\*$/u, "/**/*");
      const matcher = new Minimatch(glob, { dot: true, noext: true, nocomment: true, nonegate: true,
        braceExpandMax: 256, maxGlobstarRecursion: 8, nocase: glob.toLowerCase() === glob });
      const absolute = path.isAbsolute(glob);
      const byPath = glob.includes("/");
      let rules: Rules[] = [];
      let ancestor = scope;
      for (const part of path.relative(scope, cwd).split(path.sep).filter(Boolean)) {
        rules = await withRules(ancestor, rules);
        ancestor = path.join(ancestor, part);
        if (ignored(rules, ancestor, true)) return [];
      }
      const pending = [{ directory: cwd, rules }];
      const matches: string[] = [];
      let entries = 0, directories = 0;
      while (pending.length) {
        const next = pending.pop()!;
        guard();
        if (++directories > 4096) throw tooLarge();
        if (path.relative(next.directory, await realpath(next.directory))) throw Error("Search directory changed.");
        const local = await withRules(next.directory, next.rules);
        for await (const entry of await opendir(next.directory, { bufferSize: 128 })) {
          if (++entries > 80000 || matches.length >= 10000) throw tooLarge();
          if (entries % 128 === 0) guard();
          if (entry.isSymbolicLink() || !entry.isDirectory() && !entry.isFile() ||
            /^(?:\.git|node_modules|\.momentum)$/iu.test(entry.name)) continue;
          const file = path.join(next.directory, entry.name);
          if (!allowed(file) || ignored(local, file, entry.isDirectory())) continue;
          if (entry.isDirectory()) pending.push({ directory: file, rules: local });
          const relative = slash(path.relative(cwd, file));
          if (!matcher.match(absolute ? slash(file) : byPath ? relative : entry.name)) continue;
          matches.push(relative + (entry.isDirectory() ? "/" : ""));
          if (matches.length >= limit) return matches;
        }
      }
      return matches;
    },
  };
  return { backend: "local-files" as const, operations };
}
