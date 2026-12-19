/**
 * 聊天区 diff 语法高亮（轻量纯 JS 词法分词器，零 Monaco 依赖）。
 *
 * 原实现为着色一行代码而动态 import 整套 monaco-editor 内核（数 MB JS + 100MB+ 运行内存），
 * 在低内存设备上会造成显著卡顿。此处按语言关键字/注释/字符串/数字/类型/函数做轻量单行分词，
 * 输出映射至既有 --color-code-* 语义变量，并保持导出签名与历史版本完全兼容。
 */

export type DiffTokenSegment = { text: string; color?: string };

const EXT_TO_LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", cts: "typescript", mts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  css: "css", scss: "css", less: "css",
  html: "html", htm: "html", vue: "html",
  json: "json", jsonc: "json",
  md: "markdown", markdown: "markdown",
  py: "python", pyw: "python",
  go: "go",
  rs: "rust",
  java: "java",
  c: "cpp", h: "cpp", cpp: "cpp", cc: "cpp", hpp: "cpp",
  cs: "csharp",
  sh: "shell", bash: "shell", zsh: "shell",
  xml: "xml", svg: "xml", mxml: "xml",
  yml: "yaml", yaml: "yaml",
  ini: "ini", cfg: "ini", conf: "ini", properties: "ini",
  dockerfile: "dockerfile",
};

const TOKEN_COLOR = {
  keyword: "var(--color-code-kw)",
  string: "var(--color-code-str)",
  comment: "var(--color-code-cm)",
  number: "var(--color-code-num)",
  type: "var(--color-code-type)",
  function: "var(--color-code-fn)",
} as const;

const COMMON_JS_KEYWORDS = [
  "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "enum", "export", "extends",
  "false", "finally", "for", "from", "function", "get", "if", "implements",
  "import", "in", "instanceof", "interface", "let", "new", "null", "of",
  "package", "private", "protected", "public", "readonly", "return", "set",
  "static", "super", "switch", "this", "throw", "true", "try", "type",
  "typeof", "undefined", "var", "void", "while", "with", "yield", "as", "is",
];

const KEYWORDS: Record<string, Set<string>> = {
  typescript: new Set(COMMON_JS_KEYWORDS),
  javascript: new Set(COMMON_JS_KEYWORDS),
  python: new Set([
    "and", "as", "assert", "async", "await", "break", "class", "continue",
    "def", "del", "elif", "else", "except", "False", "finally", "for", "from",
    "global", "if", "import", "in", "is", "lambda", "None", "nonlocal", "not",
    "or", "pass", "raise", "return", "True", "try", "while", "with", "yield",
  ]),
  go: new Set([
    "break", "case", "chan", "const", "continue", "default", "defer", "else",
    "fallthrough", "for", "func", "go", "goto", "if", "import", "interface",
    "map", "package", "range", "return", "select", "struct", "switch", "type",
    "var", "true", "false", "nil",
  ]),
  rust: new Set([
    "as", "async", "await", "break", "const", "continue", "crate", "dyn",
    "else", "enum", "extern", "false", "fn", "for", "if", "impl", "in", "let",
    "loop", "match", "mod", "move", "mut", "pub", "ref", "return", "Self",
    "self", "static", "struct", "super", "trait", "true", "type", "unsafe",
    "use", "where", "while",
  ]),
  java: new Set([
    "abstract", "boolean", "break", "byte", "case", "catch", "char", "class",
    "const", "continue", "default", "do", "double", "else", "enum", "extends",
    "false", "final", "finally", "float", "for", "if", "implements", "import",
    "instanceof", "int", "interface", "long", "new", "null", "package",
    "private", "protected", "public", "return", "short", "static", "super",
    "switch", "this", "throw", "throws", "true", "try", "void", "while",
  ]),
  cpp: new Set([
    "auto", "bool", "break", "case", "catch", "char", "class", "const",
    "constexpr", "continue", "default", "delete", "do", "double", "else",
    "enum", "explicit", "extern", "false", "float", "for", "friend", "if",
    "include", "inline", "int", "long", "namespace", "new", "nullptr",
    "operator", "private", "protected", "public", "return", "short", "signed",
    "sizeof", "static", "struct", "switch", "template", "this", "throw",
    "true", "try", "typedef", "typename", "unsigned", "using", "virtual",
    "void", "volatile", "while",
  ]),
  csharp: new Set([
    "abstract", "as", "async", "await", "bool", "break", "case", "catch",
    "char", "class", "const", "continue", "default", "do", "double", "else",
    "enum", "false", "finally", "float", "for", "foreach", "if", "in", "int",
    "interface", "internal", "is", "long", "namespace", "new", "null", "object",
    "out", "override", "private", "protected", "public", "readonly", "record",
    "ref", "return", "sealed", "static", "string", "struct", "switch", "this",
    "throw", "true", "try", "typeof", "using", "var", "virtual", "void", "while",
  ]),
  shell: new Set([
    "case", "do", "done", "elif", "else", "esac", "export", "fi", "for",
    "function", "if", "in", "local", "return", "select", "then", "until", "while",
  ]),
  dockerfile: new Set([
    "FROM", "RUN", "CMD", "LABEL", "EXPOSE", "ENV", "ADD", "COPY", "ENTRYPOINT",
    "VOLUME", "USER", "WORKDIR", "ARG", "ONBUILD", "STOPSIGNAL", "HEALTHCHECK", "SHELL",
  ]),
  json: new Set(["true", "false", "null"]),
  yaml: new Set(["true", "false", "null", "yes", "no", "on", "off"]),
  css: new Set(["important", "from", "to", "and", "or", "not"]),
};

const HASH_COMMENT_LANGS = new Set(["python", "shell", "yaml", "ini", "dockerfile"]);
const SLASH_COMMENT_LANGS = new Set([
  "typescript", "javascript", "go", "rust", "java", "cpp", "csharp", "css", "json",
]);

function pushSegment(segments: DiffTokenSegment[], text: string, color?: string): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last && last.color === color) {
    last.text += text;
  } else {
    segments.push(color ? { text, color } : { text });
  }
}

function readQuoted(code: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < code.length) {
    const ch = code[i];
    if (ch === "\\" && i + 1 < code.length) {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i += 1;
  }
  return code.length;
}

function tokenizeLineSync(code: string, lang: string): DiffTokenSegment[] {
  const segments: DiffTokenSegment[] = [];
  if (!code) return segments;
  if (lang === "markdown") {
    if (/^\s*#{1,6}\s/.test(code)) return [{ text: code, color: TOKEN_COLOR.type }];
    if (/^\s*(`{3}|~{3})/.test(code)) return [{ text: code, color: TOKEN_COLOR.comment }];
  }

  const kw = KEYWORDS[lang];
  const allowHash = HASH_COMMENT_LANGS.has(lang);
  const allowSlash = SLASH_COMMENT_LANGS.has(lang);
  const isMarkup = lang === "html" || lang === "xml";
  let i = 0;

  while (i < code.length) {
    const ch = code[i]!;
    const next = code[i + 1];

    // 单行注释或块注释开头
    if (allowSlash && ch === "/" && (next === "/" || next === "*")) {
      if (next === "/") {
        pushSegment(segments, code.slice(i), TOKEN_COLOR.comment);
        break;
      }
      const close = code.indexOf("*/", i + 2);
      const end = close >= 0 ? close + 2 : code.length;
      pushSegment(segments, code.slice(i, end), TOKEN_COLOR.comment);
      i = end;
      continue;
    }
    if (allowHash && ch === "#") {
      if (lang === "ini" || i === 0 || /\s/.test(code[i - 1]!)) {
        pushSegment(segments, code.slice(i), TOKEN_COLOR.comment);
        break;
      }
    }
    if (lang === "ini" && ch === ";" && (i === 0 || /\s/.test(code[i - 1]!))) {
      pushSegment(segments, code.slice(i), TOKEN_COLOR.comment);
      break;
    }
    if (isMarkup && ch === "<" && code.startsWith("<!--", i)) {
      const close = code.indexOf("-->", i + 4);
      const end = close >= 0 ? close + 3 : code.length;
      pushSegment(segments, code.slice(i, end), TOKEN_COLOR.comment);
      i = end;
      continue;
    }

    // 字符串
    if (ch === '"' || ch === "'" || (ch === "`" && (lang === "typescript" || lang === "javascript"))) {
      const end = readQuoted(code, i, ch);
      pushSegment(segments, code.slice(i, end), TOKEN_COLOR.string);
      i = end;
      continue;
    }

    // 数字
    if (ch >= "0" && ch <= "9" && (i === 0 || !/[A-Za-z0-9_$]/.test(code[i - 1]!))) {
      let end = i + 1;
      while (end < code.length && /[0-9A-Fa-fxob_.]/.test(code[end]!)) end += 1;
      pushSegment(segments, code.slice(i, end), TOKEN_COLOR.number);
      i = end;
      continue;
    }

    // CSS @规则
    if (lang === "css" && ch === "@" && /[A-Za-z-]/.test(next ?? "")) {
      let end = i + 1;
      while (end < code.length && /[A-Za-z0-9_-]/.test(code[end]!)) end += 1;
      pushSegment(segments, code.slice(i, end), TOKEN_COLOR.keyword);
      i = end;
      continue;
    }

    // 标记语言标签名
    if (isMarkup && ch === "<") {
      const match = /^<\/?[A-Za-z][A-Za-z0-9:._-]*/.exec(code.slice(i));
      if (match) {
        const prefixLen = match[0].startsWith("</") ? 2 : 1;
        pushSegment(segments, match[0].slice(0, prefixLen));
        pushSegment(segments, match[0].slice(prefixLen), TOKEN_COLOR.type);
        i += match[0].length;
        continue;
      }
    }

    // 标识符 / 关键字 / 函数调用 / 类型名
    if (/[A-Za-z_$]/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /[A-Za-z0-9_$-]/.test(code[end]!)) {
        // 仅 CSS/YAML 允许连字符作为标识符一部分
        if (code[end] === "-" && lang !== "css" && lang !== "yaml") break;
        end += 1;
      }
      const word = code.slice(i, end);
      const isCall = code[end] === "(";
      let color: string | undefined;
      if (kw?.has(word) || (lang === "dockerfile" && kw?.has(word.toUpperCase()))) {
        color = TOKEN_COLOR.keyword;
      } else if (lang === "json" && /^\s*:/.test(code.slice(end))) {
        color = TOKEN_COLOR.function;
      } else if (lang === "yaml" && code[end] === ":" && (end + 1 === code.length || /\s/.test(code[end + 1]!))) {
        color = TOKEN_COLOR.function;
      } else if (isCall) {
        color = TOKEN_COLOR.function;
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
        color = TOKEN_COLOR.type;
      }
      pushSegment(segments, word, color);
      i = end;
      continue;
    }

    pushSegment(segments, ch);
    i += 1;
  }

  return segments;
}

export function inferLang(filePath: string): string | undefined {
  const base = filePath.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  if (base === "dockerfile") return "dockerfile";
  const ext = base.includes(".") ? base.split(".").pop() : undefined;
  if (!ext) return undefined;
  return EXT_TO_LANG[ext];
}

/** 轻量分词器无需异步预加载语言包，保留导出以兼容既有调用方。 */
export function warmupLanguage(_lang: string): Promise<void> {
  return Promise.resolve();
}

export async function tokenizeLine(code: string, lang: string): Promise<DiffTokenSegment[] | null> {
  if (!lang || !KEYWORDS[lang] && lang !== "html" && lang !== "xml" && lang !== "ini" && lang !== "markdown") {
    return null;
  }
  return tokenizeLineSync(code.replace(/\n/g, " "), lang);
}

export async function tokenizeLines(codes: string[], lang: string): Promise<Array<DiffTokenSegment[] | null>> {
  if (!lang || !KEYWORDS[lang] && lang !== "html" && lang !== "xml" && lang !== "ini" && lang !== "markdown") {
    return codes.map(() => null);
  }
  return codes.map((c) => tokenizeLineSync(c.replace(/\n/g, " "), lang));
}
