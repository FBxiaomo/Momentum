import { canonicalPolicyPath, isWithin } from "./access-policy";

export function isSensitiveFile(target: string): boolean {
  return /(?:^|[\\/])(?:\.env(?:\.[^\\/]+)?|\.npmrc|\.netrc|\.git-credentials|id_rsa|id_ed25519|[^\\/]+\.(?:pem|p12|pfx|key))$/i.test(target);
}

// Parse a closed subset of each shell. An unrecognized character must stop
// scanning, even if the rest of the line would be a valid read command.
function tokenize(command: string, powershell: boolean): string[] | null {
  if (!powershell && /[\\\x60$]/.test(command)) return null;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x60\u2018-\u201f\u0085\u2028\u2029]/.test(command)) return null;
  const tokens: string[] = [];
  const lexer = /[ \t]+|\r?\n|'[^'\r\n$]*'|"[^"\r\n$]*"|[|(){},;]|[\w.\\/:$*?=-]+/gy;
  while (lexer.lastIndex < command.length) {
    const token = lexer.exec(command)?.[0];
    if (!token) return null;
    if (/^[ \t]/.test(token)) continue;
    if (/^['"]/.test(token)) {
      const start = lexer.lastIndex - token.length;
      if ((start && !/[\s(,{]/.test(command[start - 1]!)) || /[^\s)}|,;]/.test(command[lexer.lastIndex] ?? "")) return null;
    }
    tokens.push(token.endsWith("\n") ? "\n" : token);
  }
  return tokens;
}

function literal(token: string): string {
  return /^['"]/.test(token) ? token.slice(1, -1) : token;
}

const sensitiveNames = new Set([
  ".ssh", ".aws", ".azure", ".kube", ".docker", ".gnupg", ".gnupg2", ".config", ".git", ".momentum", ".pi",
  ".pypirc", ".curlrc", ".wgetrc", ".bash_history", ".zsh_history", ".gitconfig", ".mcp.json", ".bashrc", ".envrc",
  ".bash_profile", ".zshrc", ".zprofile", ".profile", ".yarnrc", ".yarnrc.yml", "credential", "credentials",
  "credentials.json", "auth.json", "secret.json", "secrets.json", "id_dsa", "id_ecdsa", "windows", "system32",
  "programdata", "etc", "proc", "sys", "recovery", "system volume information",
]);

function sensitivePath(value: string): boolean {
  return value.split(/[\\/]/).some(part => (part !== "." && /[. ]$/.test(part))
    || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
    || isSensitiveFile(part) || sensitiveNames.has(part.toLowerCase()));
}

function safePath(value: string, cwd: string, resolve: typeof canonicalPolicyPath): boolean {
  if (!value || value !== value.trim() || /[~$*?[\]<>|%]/.test(value) || /^[\\/]/.test(value)
    || value.replace(/^[a-z]:[\\/]/i, "").includes(":") || sensitivePath(value)) return false;
  const target = resolve(value, cwd);
  return isWithin(resolve(cwd, cwd), target) && !sensitivePath(target);
}

const versionTools = new Set(["node", "npm", "pnpm", "yarn", "cargo", "rustc", "tsc", "deno", "bun", "dotnet", "rg", "git"]);
const gitQueries = new Set(["status", "diff", "log", "show", "ls-files", "rev-parse", "rev-list", "shortlog", "describe"]);
function gitQuery(args: string[], cwd: string, resolve: typeof canonicalPolicyPath): boolean {
  const [verb, ...rest] = args;
  if (verb === "branch") {
    return rest.every(arg => /^(?:--(?:list|show-current|all|remotes|verbose|no-color)|-[arv]|-vv)$/.test(arg));
  }
  if (!verb || !gitQueries.has(verb)) return false;
  let paths = false;
  return rest.every(arg => {
    if (paths) return !arg.startsWith("-") && safePath(arg, cwd, resolve);
    if (arg === "--") { paths = true; return true; }
    if (arg.startsWith("-")) {
      return /^(?:-[0-9]+|-n[0-9]*|-[sbpuz]|-sb|--(?:short|branch|porcelain(?:=v[12])?|untracked-files(?:=(?:no|normal|all))?|oneline|graph|all|decorate|no-decorate|no-color|no-patch|no-merges|no-ext-diff|no-textconv|stat|numstat|shortstat|name-only|name-status|summary|cached|staged|check|show-toplevel|abbrev-ref|is-inside-work-tree|max-count=\d+))$/.test(arg);
    }
    return /^[\w./-]+$/.test(arg) && safePath(arg, cwd, resolve);
  });
}

// Only property comparisons and boolean combinations inside Where-Object.
function predicate(tokens: string[]): boolean {
  let index = 0;
  const peek = () => tokens[index]?.toLowerCase() ?? "";
  const atom = () => {
    const token = tokens[index++] ?? "";
    return /^\$_(?:\.[a-z_]\w*)?$|^\$(?:true|false|null)$|^\d+(?:\.\d+)?(?:kb|mb|gb)?$/i.test(token)
      || /^['"]/.test(token);
  };
  function term(depth: number): boolean {
    if (depth > 16) return false;
    if (peek() === "-not") index++;
    if (peek() === "(") {
      index++;
      if (!expression(depth + 1) || peek() !== ")") return false;
      index++;
      return true;
    }
    if (!atom()) return false;
    if (/^-(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch)$/.test(peek())) {
      index++;
      return atom();
    }
    return true;
  }
  function expression(depth: number): boolean {
    if (!term(depth)) return false;
    while (peek() === "-and" || peek() === "-or") {
      index++;
      if (!term(depth)) return false;
    }
    return true;
  }
  return expression(0) && index === tokens.length;
}

const transforms = new Set(["select-object", "sort-object", "measure-object", "format-table", "format-list", "out-string"]);
const pathQueries = new Set(["get-childitem", "get-item", "get-content", "test-path", "resolve-path", "get-filehash", "select-string", "ls", "dir", "cat", "type"]);
const safeParameters = /^-(?:literalpath|path|file|directory|recurse|depth|force|name|raw|totalcount|tail|first|last|skip|readcount|encoding|erroraction|pathtype|filter|include|exclude|pattern|simplematch|casesensitive|list|quiet|algorithm|hidden|attributes)$/i;
const transformArg = /^(?:,|[a-z_]\w*|\d+|-(?:first|last|skip|unique|property|expandproperty|descending|ascending|sum|average|maximum|minimum|line|word|character|autosize|wrap|width|stream))$/i;

function readStage(stage: string[], previous: string | undefined, powershell: boolean, cwd: string, resolve: typeof canonicalPolicyPath): boolean {
  const [name, ...tokens] = stage;
  if (!name) return false;
  const first = previous === undefined;
  const verb = powershell ? name.toLowerCase() : name;
  if (powershell && !first && verb === "where-object") {
    return tokens[0] === "{" && tokens.at(-1) === "}" && predicate(tokens.slice(1, -1));
  }
  if (powershell && transforms.has(verb)) return tokens.every(token => transformArg.test(literal(token)));
  if (powershell && !first && !(verb === "select-string" && previous === "get-content")) return false;
  if (tokens.some(t => /[$(){}]/.test(t))) return false;
  const args = tokens.map(literal);
  const exe = powershell ? verb.replace(/\.exe$/, "") : verb;
  if (versionTools.has(exe) && args.length === 1 && (args[0] === "--version"
    || (args[0] === "-v" && ["node", "npm", "pnpm", "yarn", "tsc", "bun", "git"].includes(exe)))) return true;
  if (/^(?:python3?|py|pip3?)$/.test(exe)) return args.length === 1 && ["--version", "-V"].includes(args[0]!);
  if (exe === "git") return first && gitQuery(args, cwd, resolve);
  if (["pwd", "whoami", "date"].includes(verb)) return !args.length;
  if (verb === "echo" || (powershell && ["write-output", "write-host"].includes(verb))) {
    return args.every(arg => !arg.startsWith("-") && !sensitivePath(arg) && !/[*?[\]~]/.test(arg));
  }
  if (powershell) {
    if (["get-location", "get-date", "$pwd", "$psversiontable", "$psversiontable.psversion", "$env:path"].includes(verb)) return !args.length;
    if (verb === "get-command") return args.every(arg => /^(?:,|-all|-name|-commandtype|[\w][\w.-]*)$/i.test(arg) && !sensitivePath(arg));
    if (!pathQueries.has(verb)) return false;
    return args.every((arg, index) => {
      if (arg.startsWith("-")) return safeParameters.test(arg);
      if (arg === ",") return true;
      if (verb === "get-childitem" && /^-filter$/i.test(args[index - 1] ?? "") && /^\*\.[a-z0-9]+$/i.test(arg)) {
        return !isSensitiveFile(arg) && !/^\*\.env$/i.test(arg);
      }
      return safePath(arg, cwd, resolve);
    });
  }
  if (["uname", "which", "basename", "dirname", "realpath", "stat", "tree", "ls", "dir", "cat", "head", "tail", "wc", "grep", "rg"].includes(verb)) {
    return args.every(arg => arg.startsWith("-")
      ? /^(?:-[alihnEFwcs]+|-\d+|--(?:files|line-number|count|ignore-case|fixed-strings|no-heading|no-filename))$/.test(arg)
      : safePath(arg, cwd, resolve));
  }
  return false;
}

export function needsCommandReview(command: string, shell = "powershell", cwd = process.cwd(), resolve = canonicalPolicyPath): boolean {
  if (shell !== "powershell" && shell !== "bash") return true;
  const powershell = shell === "powershell";
  const tokens = tokenize(command, powershell);
  if (!tokens?.length) return true;
  if (powershell && tokens[0] === "(" && tokens.at(-2) === ")" && /^\.(?:length|count)$/i.test(tokens.at(-1)!)) {
    tokens.splice(-2);
    tokens.shift();
  }
  let previous: string | undefined;
  let stage: string[] = [];
  for (const [index, token] of tokens.entries()) {
    if (token === "\n" && (!stage.length || stage.at(-1) === "{" || tokens[index + 1] === "}")) continue;
    if (token === "|" || token === ";" || token === "\n") {
      if (!readStage(stage, previous, powershell, cwd, resolve)) return true;
      previous = token === "|" ? stage[0]!.toLowerCase() : undefined;
      stage = [];
    } else {
      stage.push(token);
    }
  }
  return stage.length ? !readStage(stage, previous, powershell, cwd, resolve) : previous !== undefined;
}

/** Unrecognized MCP actions can write remotely without any local file arguments. */
export function needsMcpReview(name: string): boolean {
  const action = name.split("__").at(-1) ?? "";
  return !/^(?:read|get|list|search|find|describe|query|inspect|lookup)(?:_|$)/i.test(action)
    || /(?:delete|remove|update|write|upload|send|publish|execute|deploy|create|move|patch)/i.test(action);
}
