import DOMPurify from "dompurify";
import { marked, type Links, type Tokens } from "marked";
import { chatMarkdownLexer, trimBareUrlTail } from "./chat-markdown-lexer";
import { markdownFileLink } from "./markdown-file-link";

/**
 * markdown 渲染管线（聊天消息正文与编辑器预览共用）。
 *
 * 抽成独立模块的原因：两处各写一份必然漂移——净化和链接白名单一旦漏在某一侧，
 * 就等于给渲染路径开了个注入口子，而这种不一致从界面上看不出来。
 */

// 链接渲染:加 target="_blank" rel="noopener"——新窗口打开,
// 主进程 setWindowOpenHandler 拦截后转系统浏览器(否则点击链接窗口内跳走,EM 界面被替换无法返回)
const mdRenderer = new marked.Renderer();

/** HTML 属性值转义(& " < >)——href/title 拼进标签前必须转义,防属性逃逸注入(如 onerror=) */
function escapeHtmlAttr(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** href 协议白名单:http/https/mailto;其余(含 javascript:/data:/vbscript: 与未知协议)→ null(降级纯文本) */
function safeHref(href: string): string | null {
  const trimmed = href.trim();
  // 控制字符/空白(如 "java\nscript:")可绕过协议匹配,白名单通过后再拒一次
  if (/[\u0000-\u0020]/.test(trimmed)) return null;
  return /^(https?:|mailto:)/i.test(trimmed) ? trimmed : null;
}

function renderLink({ href, title }: Tokens.Link, text: string, showEmptyTarget = false) {
  const safe = safeHref(href);
  if (!safe) return text; // 协议不在白名单 → 渲染纯文本,不生成可点击链接
  if (showEmptyTarget && !text.trim()) text = escapeHtmlAttr(safe);
  const titleAttr = title ? ` title="${escapeHtmlAttr(title)}"` : "";
  return `<a href="${escapeHtmlAttr(safe)}" target="_blank" rel="noopener noreferrer"${titleAttr}>${text}</a>`;
}
mdRenderer.link = token => renderLink(token, token.tokens.map(t => t.raw).join(""));

const chatMdRenderer = new marked.Renderer();
chatMdRenderer.link = function(token) {
  const file = !safeHref(token.href) && markdownFileLink(token.href);
  const label = this.parser.parseInline(token.tokens);
  if (!file) return renderLink(token, label, true);
  const path = escapeHtmlAttr(file.path);
  const line = file.line === undefined ? "" : ' data-chat-file-line="' + file.line + '"';
  const title = path + (file.line === undefined ? "" : ":" + file.line);
  return '<a href="#" class="chat-file-link" data-chat-file-path="' + path + '"' + line
    + ' title="' + title + '">' + (label.trim() ? label : path) + '</a>';
};

const MD_CACHE_MAX_ENTRIES = 200;
const MD_CACHE_MAX_CHARS = 1_500_000;
const MD_CACHE_ENTRY_LIMIT = 32_768;
const mdCache = new Map<string, string>();
let mdCacheChars = 0;

function readMdCache(key: string): string | undefined {
  const hit = mdCache.get(key);
  if (hit === undefined) return undefined;
  // 命中时刷新 LRU 顺序
  mdCache.delete(key);
  mdCache.set(key, hit);
  return hit;
}

function writeMdCache(key: string, value: string): void {
  const entryChars = key.length + value.length;
  if (entryChars > MD_CACHE_ENTRY_LIMIT * 2) return;
  const prev = mdCache.get(key);
  if (prev !== undefined) {
    mdCacheChars -= key.length + prev.length;
    mdCache.delete(key);
  }
  while (mdCache.size >= MD_CACHE_MAX_ENTRIES || mdCacheChars + entryChars > MD_CACHE_MAX_CHARS) {
    const oldestKey = mdCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestVal = mdCache.get(oldestKey) ?? "";
    mdCacheChars -= oldestKey.length + oldestVal.length;
    mdCache.delete(oldestKey);
  }
  mdCache.set(key, value);
  mdCacheChars += entryChars;
}

/** markdown → 净化后的 HTML。marked 输出统一经 DOMPurify 净化——AI 输出/被读取的项目文件
 *  可含 <script>/<img onerror> 等载荷,直接进 dangerouslySetInnerHTML 会执行 */
export function renderMarkdownToHtml(text: string, options?: { textOnly?: boolean; links?: boolean; fileLinks?: boolean; references?: Links }): string {
  const canCache = !options?.references && text.length <= MD_CACHE_ENTRY_LIMIT;
  const cacheKey = canCache
    ? `${options?.textOnly ? 1 : 0}${options?.links === false ? 0 : 1}${options?.fileLinks ? 1 : 0}:${text}`
    : "";
  if (canCache) {
    const cached = readMdCache(cacheKey);
    if (cached !== undefined) return cached;
  }
  const renderer = options?.fileLinks && !options.textOnly ? chatMdRenderer : mdRenderer;
  let html: string;
  if (renderer === chatMdRenderer || options?.references) {
    const lexer = chatMarkdownLexer(options?.references);
    html = marked.parser(lexer.lex(text), { breaks: true, renderer });
  } else if (options?.links !== false) {
    // 即使未开启本地文件链接（如 Mlin 对话），裸网址末尾的中文句号等标点也不应被 GFM autolink 并入 href。
    const tokenizer = new marked.Tokenizer();
    const url = tokenizer.url.bind(tokenizer);
    tokenizer.url = src => url(trimBareUrlTail(src));
    const lexer = new marked.Lexer({ gfm: true, breaks: true, tokenizer });
    html = marked.parser(lexer.lex(text), { breaks: true, renderer });
  } else {
    html = marked.parse(text, { breaks: true, renderer }) as string;
  }
  const sanitized = options?.textOnly
    ? DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ["p", "br", "strong", "em", "del", "pre", "code", "ul", "ol", "li", "blockquote", "hr",
          "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", ...(options.links === false ? [] : ["a"])],
        ALLOWED_ATTR: options.links === false ? [] : ["href", "target", "rel"], ALLOW_DATA_ATTR: false,
      })
    : DOMPurify.sanitize(html);
  if (canCache) writeMdCache(cacheKey, sanitized);
  return sanitized;
}

/** markdown 正文容器 class（聊天消息正文与编辑器预览共用一套字号/行距/代码块样式）。
 *  字号由 index.css 的 .chat-messages / .selectable .prose 规则给到 var(--text-body)，
 *  故使用方须让该容器落在这些祖先之下（编辑器预览在滚动容器上挂 selectable） */
export const MARKDOWN_PROSE_CLASS =
  "leading-relaxed prose prose-sm max-w-none break-words [&_p:first-child]:mt-0 [&_p:last-child]:mb-0 [&_h1]:[font-size:1.5em] [&_code]:[font-size:var(--text-detail)] prose-headings:text-text-primary prose-p:text-text-primary prose-strong:text-text-primary prose-a:text-accent prose-li:text-text-primary";
