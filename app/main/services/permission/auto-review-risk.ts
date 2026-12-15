import { parse } from "shell-quote";

// Only simple, well-understood commands skip review. Scripts, dynamic expressions,
// network clients and unrecognized executables may have effects beyond their argv.
const routineCommands = new Set([
  "pwd", "whoami", "echo", "printf", "ls", "dir", "cat", "head", "tail", "wc",
  "stat", "which", "where", "grep", "rg", "tree", "uname", "realpath", "basename", "dirname",
  "get-location", "get-date", "get-command", "get-childitem", "get-content", "get-item",
  "get-filehash", "test-path", "resolve-path", "write-output", "write-host", "select-string",
  "select-object", "measure-object", "sort-object", "format-table", "format-list",
]);
const gitQueries = new Set(["status", "log", "diff", "show", "ls-files", "rev-parse", "rev-list", "shortlog", "describe"]);

export function isSensitiveFile(target: string): boolean {
  return /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|[^\\/]+\.(?:pem|p12|pfx|key))$/i.test(target);
}

export function needsCommandReview(command: string): boolean {
  if (/[\r\n$`{}()<>]/.test(command)) return true;
  let parts: ReturnType<typeof parse>;
  try { parts = parse(command.replaceAll("\\", "/")); } catch { return true; }
  const words: string[] = [];
  const routine = () => {
    const verb = words[0]?.toLowerCase().replace(/\.exe$/, "");
    if (!verb || words.some(isSensitiveFile)) return false;
    if (words.some(word => /^(?:--(?:output|ext-diff|textconv|exec|pre|open-files-in-pager)|-o|--pre-glob)(?:=|$)/i.test(word))) return false;
    if (verb === "date") return words.length === 1;
    if (verb === "git") return gitQueries.has(words[1] ?? "") || words[1] === "--version";
    if (["node", "python", "python3", "npm", "pnpm", "yarn", "cargo"].includes(verb)) {
      return words.length === 2 && ["--version", "-v"].includes(words[1]!);
    }
    return routineCommands.has(verb);
  };
  for (const part of parts) {
    if (typeof part === "string") words.push(part);
    else if ("op" in part && ["|", "&&", "||", ";"].includes(part.op)) {
      if (!routine()) return true;
      words.length = 0;
    } else return true;
  }
  return !routine();
}

/** Unrecognized MCP actions can write remotely without any local file arguments. */
export function needsMcpReview(name: string): boolean {
  const action = name.split("__").at(-1) ?? "";
  return !/^(?:read|get|list|search|find|describe|query|inspect|lookup)(?:_|$)/i.test(action)
    || /(?:delete|remove|update|write|upload|send|publish|execute|deploy|create|move|patch)/i.test(action);
}
