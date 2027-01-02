import { marked, type Links } from "marked";
import { markdownFileLink } from "./markdown-file-link";

/** 仅为未按 Markdown 要求包裹空格的本地路径补尖括号。由分词器调用，不改写代码或正文。 */
function spacedFileLink(src: string) {
  const prefix = /^!?\[(?:\\.|[^\[\]\\\n])*\]\(/.exec(src)?.[0];
  if (!prefix) return;
  let depth = 0;
  for (let i = prefix.length; i < src.length && i <= prefix.length + 4096; i++) {
    const ch = src[i];
    if (ch === "\n" || ch === "<" || ch === ">") return;
    if (ch === "\\" && (src[i + 1] === "(" || src[i + 1] === ")")) { i++; continue; }
    if (ch === "(") depth++;
    if (ch !== ")") continue;
    if (depth > 0) { depth--; continue; }
    const destination = src.slice(prefix.length, i).trim();
    const title = / (?:"[^"]*"|'[^']*')$/.exec(destination)?.[0] ?? "";
    const href = destination.slice(0, destination.length - title.length).trimEnd();
    if (!href.includes(" ")) return;
    const file = markdownFileLink(href);
    if (!file || !/[./]/.test(file.path)) return;
    return { wrapped: prefix + "<" + href + ">" + title + ")", raw: src.slice(0, i + 1) };
  }
}

/** 按块识别定义，排除代码示例，不重复解析行内内容。 */
export function chatLinkDefinitions(text: string): Links | undefined {
  if (!text.includes("]:")) return;
  const lexer = new marked.Lexer({ gfm: true, breaks: true });
  lexer.blockTokens(text.replace(/\r\n?/g, "\n"));
  return lexer.tokens.links;
}

/** 只处理 GFM 裸网址末尾紧贴的中文标点与括号，显式 Markdown 链接保持原样。 */
export function trimBareUrlTail(src: string): string {
  if (/^(?:https?:\/\/|www\.)/i.test(src)) {
    return /^[^\s<>\x60"“”‘’「」『』【】、，。！？；：（）]+/u.exec(src)?.[0] ?? src;
  }
  return src;
}

/** 正文与交付卡片共用，避免更改编辑器、公告等页面的 Markdown 规则。 */
export function chatMarkdownLexer(references?: Links) {
  const tokenizer = new marked.Tokenizer();
  const link = tokenizer.link.bind(tokenizer);
  tokenizer.link = src => {
    const standard = link(src);
    if (standard) return standard;
    const file = spacedFileLink(src);
    if (!file) return;
    const token = link(file.wrapped);
    if (token) token.raw = file.raw;
    return token;
  };
  const url = tokenizer.url.bind(tokenizer);
  tokenizer.url = src => url(trimBareUrlTail(src));
  const lexer = new marked.Lexer({ gfm: true, breaks: true, tokenizer });
  if (references) Object.assign(lexer.tokens.links, references);
  return lexer;
}
