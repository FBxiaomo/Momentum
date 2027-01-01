import { SubagentGlyph } from "./ui/SubagentIcon";
import { isFullAccessRequiredBlock, isQuietSystemProtectionBlock, toolResultText } from "../lib/tool-result-text";
import { diffBody, toolPresentation, type ToolPresentation } from "@shared/tool-presentation";
import { appText } from "../lib/i18n";
import { uiText, useUiLocale } from "../lib/i18n";
import { WorkView } from "./chat-work-context";
import { ChatFileLinkContext, chatFileLine } from "./chat-file-link";
import { chatFileLinkSelector } from "@shared/chat-file-link";
import { createContext, useContext, useState, useMemo, useEffect, useLayoutEffect, useRef, memo } from "react";
import type { Links } from "marked";
import { chatLinkDefinitions } from "../lib/chat-markdown-lexer";
import { burstFrame, packetWindow, planProseBurst, type ProseBurst } from "./stream-burst-paint";
import { ThinkingIcon } from "./ThinkingIcon";
import { knowledgeToolLabel } from "./tool-activity";
import { useCodeToolDisclosure } from "./code-tool-disclosure";
import { useFoldBody } from "./ui/useFoldBody";
import { useIndicatorTransition } from "./ui/useIndicatorTransition";
import type { StreamEntry } from "./StreamPanel";
import { inferLang, tokenizeLines } from "../lib/diff-highlight";
import { MARKDOWN_PROSE_CLASS, renderMarkdownToHtml } from "../lib/markdown";
import { measureChatMarkdown } from "../lib/render-metrics";
import { ChatDiagram } from "./ChatDiagram";
import { ChatHtmlPreview } from "./ChatHtmlPreview";
import { PlainFenceBlock } from "./PlainFenceBlock";
import { fadeTailChars, splitTailText, TAIL_FADE_CHARS } from "../lib/tail-fade";
import { ProjectHtmlContext, useProjectFile } from "./project-file-context";
import { intentFromInput } from "@shared/tool-intent";
import { followDecision } from "./chat-utils";
import type { NestedToolCalls } from "@shared/nested-calls";

/** 从文件路径取文件名(tab 标题/标题行显示用) */
function baseName(p: string): string {
  const seg = p.split(/[\\/]/).pop();
  return seg || p;
}

// ── 工具标题元数据:中文动作词 + Lucide 图标(按工具名归类) ──────────────
// 基础工具:bash→命令/终端, edit→编辑/方笔, read→查看/眼, write→编写/笔
// 自定义工具按类别配图标:agent=bot, 知识技能=wrench, MCP=plug, 项目=folder-kanban,
// issue=bug, 网络=globe, 待办=list-clock, ask=message-question, 图片=scan-search
const TOOL_LABELS: Record<string, string> = {
  get memory() { return uiText("memory.title"); },
  get experience() { return uiText("experience.title"); },
  get search_experiences() { return uiText("experience.search"); },
  get generate_image() { return uiText("pi.generateImage"); },
  get bash() { return uiText("ui.ChatBlocks.command"); }, get edit() { return uiText("menu.edit"); }, get read() { return uiText("ui.ChatBlocks.view"); }, get write() { return uiText("ui.ChatBlocks.write"); }, get grep() { return uiText("ui.ChatBlocks.searchFiles"); },
  get find() { return uiText("ui.ChatBlocks.findFiles"); }, get ls() { return uiText("ui.ChatBlocks.listDirectory"); }, powershell: "PowerShell",
  get task() { return uiText("ui.ChatBlocks.delegateAgent"); }, get create_agent_template() { return uiText("ui.ChatBlocks.createTemplate"); }, get list_agents() { return uiText("ui.ChatBlocks.viewAgents"); },
  get read_agent_log() { return uiText("ui.ChatBlocks.readLogs"); }, get stop_agent() { return uiText("ui.ChatBlocks.stopAgent"); },
  get use_skill() { return uiText("ui.ChatBlocks.loadSkill"); }, get manage_skill() { return uiText("ui.ChatBlocks.manageSkills"); }, get learn() { return uiText("ui.ChatBlocks.saveExperience"); },
  get import_skill() { return uiText("ui.ChatBlocks.import"); }, get import_mcp_server() { return uiText("ui.ChatBlocks.import"); },
  // Retired tool calls remain readable in existing chat history.
  get show_confirm_dev() { return uiText("ui.ChatBlocks.confirmDevelopment"); }, get refresh_tasks() { return uiText("ui.ChatBlocks.refreshTasks"); },
  get set_task_status() { return uiText("ui.ChatBlocks.updateTask"); }, get show_prototype() { return uiText("ui.ChatBlocks.previewPrototype"); },
  get list_issues() { return uiText("ui.ChatBlocks.viewIssues"); }, get set_issue_status() { return uiText("ui.ChatBlocks.updateIssue"); },
  get web_fetch() { return uiText("ui.ChatBlocks.fetchPage"); }, get web_search() { return uiText("ui.ChatBlocks.searchWeb"); },
  get todo_write() { return uiText("ui.ChatBlocks.updateSteps"); }, get todo_user() { return uiText("ui.ChatBlocks.userToDos"); },
  get ask_user() { return uiText("ui.ChatBlocks.askQuestion"); }, get describe_image() { return uiText("ui.ChatBlocks.viewImage"); },
  get offer_domain_guidance() { return uiText("collaboration.offer"); },
  get search_mcp_tools() { return uiText("ui.ChatBlocks.findMcpTools"); }, call_mcp_tool: "MCP",
  get codemode() { return uiText("ui.ChatBlocks.runScript"); }, get tool_search() { return uiText("ui.ChatBlocks.findTools"); },
  get list_mcp_resources() { return uiText("ui.ChatBlocks.listResources"); }, get list_mcp_resource_templates() { return uiText("ui.ChatBlocks.listResourceTemplates"); }, get read_mcp_resource() { return uiText("ui.ChatBlocks.readResource"); },
};

/** 工具图标:按 name 归类的 Lucide SVG path(不含外层 svg——ToolIcon 统一包) */
function toolIconPaths(name: string): JSX.Element | null {
  let n = name.toLowerCase();
  if (n.startsWith("mcp__") || n === "search_mcp_tools" || n === "call_mcp_tool") n = "mcp"; // MCP 工具统一扳手
  switch (n) {
    // 光标那笔带 icon-cursor 类：供终端类胶囊做光标闪烁，样式按祖先作用域限定（如 .shell-pill-icon），
    // 其他地方用到同一图标不受影响
    case "bash": case "powershell": return (<><path d="m7 11 2-2-2-2"/><path className="icon-cursor" d="M11 13h4"/><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/></>);
    case "edit": return (<><path d="M12.659 22H18a2 2 0 0 0 2-2V8a2.4 2.4 0 0 0-.706-1.706l-3.588-3.588A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v9.34"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M10.378 12.622a1 1 0 0 1 3 3.003L8.36 20.637a2 2 0 0 1-.854.506l-2.867.837a.5.5 0 0 1-.62-.62l.836-2.869a2 2 0 0 1 .506-.853z"/></>);
    case "read": return (<><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></>);
    case "generate_image": return (<><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="1"/><path d="m21 15-5-5L5 21"/></>);
    case "write": return (<><path d="M13 21h8"/><path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/></>);
    // 搜索文件(file-search-corner)
    case "grep": return (<><path d="M11.1 22H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.706.706l3.589 3.588A2.4 2.4 0 0 1 20 8v3.25"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="m21 22-2.88-2.88"/><circle cx="16" cy="17" r="3"/></>);
    // 目录类(find 展开态 / ls 收起态)——路径数据与 FileTreePanel 的 folder-open / folder 同源(Lucide)
    case "find": return (<path d="m6 14 1.5-2.9A2 2 0 019.24 10H20a2 2 0 011.94 2.5l-1.54 6a2 2 0 01-1.95 1.5H4a2 2 0 01-2-2V7c0-1.1.9-2 2-2h2"/>);
    case "ls": return (<path d="M20 20a2 2 0 002-2V8a2 2 0 00-2-2h-7.9a2 2 0 01-1.69-.9L9.6 3.9A2 2 0 007.93 3H4a2 2 0 00-2 2v13a2 2 0 002 2z"/>);
    // agent 类(bot)
    case "task": case "create_agent_template": case "list_agents": case "read_agent_log": case "stop_agent":
      return <SubagentGlyph />;
    // 知识/技能(wrench)
    case "memory": case "experience": case "learn": case "search_experiences": case "use_skill": case "manage_skill":
    case "import_skill": case "import_mcp_server":
      return (<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z"/>);
    // MCP 工具调用(plug 插头)
    case "mcp":
      return (<><path d="M12 22v-5"/><path d="M15 8V2"/><path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z"/><path d="M9 8V2"/></>);
    // 项目类(folder-kanban)
    case "show_confirm_dev": case "refresh_tasks": case "set_task_status":
    case "show_prototype":
      return (<><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z"/><path d="M8 10v4"/><path d="M12 10v2"/><path d="M16 10v6"/></>);
    // issue(bug)
    case "list_issues": case "set_issue_status":
      return (<><path d="M12 20v-9"/><path d="M14 7a4 4 0 0 1 4 4v3a6 6 0 0 1-12 0v-3a4 4 0 0 1 4-4z"/><path d="M14.12 3.88 16 2"/><path d="M21 21a4 4 0 0 0-3.81-4"/><path d="M21 5a4 4 0 0 1-3.55 3.97"/><path d="M22 13h-4"/><path d="M3 21a4 4 0 0 1 3.81-4"/><path d="M3 5a4 4 0 0 0 3.55 3.97"/><path d="M6 13H2"/><path d="m8 2 1.88 1.88"/><path d="M9 7.13V6a3 3 0 1 1 6 0v1.13"/></>);
    // 联网搜索(world-search:地球 + 放大镜)
    case "web_search":
      return (<><path d="M21 12a9 9 0 1 0 -9 9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h7.9"/><path d="M11.5 3a17 17 0 0 0 0 18"/><path d="M12.5 3a16.984 16.984 0 0 1 2.574 8.62"/><path d="M15 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0"/><path d="M20.2 20.2l1.8 1.8"/></>);
    // 抓取网页(world-download:地球 + 下箭头)——与搜索同族但动作不同,图标必须能区分
    case "web_fetch":
      return (<><path d="M21 12a9 9 0 1 0 -9 9"/><path d="M3.6 9h16.8"/><path d="M3.6 15h8.4"/><path d="M11.578 3a17 17 0 0 0 0 18"/><path d="M12.5 3c1.719 2.755 2.5 5.876 2.5 9"/><path d="M18 14v7m-3 -3l3 3l3 -3"/></>);
    // 待办(list-clock)
    case "todo_write": case "todo_user":
      return (<><path d="M16 13v2.2l1.6 1"/><path d="M3 12h3.458"/><path d="M3 19h3.832"/><path d="M3 5h18"/><circle cx="16" cy="15" r="6"/></>);
    // ask(message-circle-question-mark)
    case "ask_user": case "offer_domain_guidance":
      return (<><path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></>);
    // 图片(photo-ai)
    case "describe_image":
      return (<><path d="M15 8h.01"/><path d="M10 21h-4a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v5"/><path d="M3 16l5-5c.928-.893 2.072-.893 3 0l1 1"/><path d="M14 21v-4a2 2 0 1 1 4 0v4"/><path d="M14 19h4"/><path d="M21 15v6"/></>);
    default: return null;
  }
}

// ── Block types ──────────────────────────────────────

interface TextBlock {
  kind: "text";
  text: string;
  keyPrefix?: string;
}

interface ThinkingBlock {
  kind: "thinking";
  text: string;
}

interface ToolItem {
  name: string;
  input: unknown;
  id?: string;
  /** 工具执行结果(由 tool_result 事件按 toolUseId 关联;edit 的返回含 diff) */
  result?: string;
  presentation?: ToolPresentation;
  /** 结果是否错误(tool_result 的 is_error) */
  resultError?: boolean;
  /** 执行中标记:本批 entries 内尚无匹配 tool_result(与 streaming 结合显示转圈;回合结束的残留不转) */
  pending?: boolean;
  /** bash 执行中的累积输出(tool_progress 增量拼接;结束后保留,展开区显示) */
  liveOutput?: string;
  nestedCalls?: NestedToolCalls;
  durationMs?: number;
  imagePath?: string;
}

interface ToolGroupBlock {
  kind: "tool-group";
  items: ToolItem[];
}

interface SystemBlock {
  kind: "system";
  message: string;
}

/** 工具结果独立块(工具调用被隐藏/未显示时的结果,如 edit diff) */
interface ToolResultOnlyBlock {
  kind: "tool-result-only";
  durationMs?: number;
  imagePath?: string;
  presentation?: ToolPresentation;
  content: string;
  isError?: boolean;
  /** 工具名(edit → "编辑" 标签,其他 → 工具名) */
  name?: string;
  /** 关联工具调用的文件路径(语言推断用) */
  filePath?: string;
  /** 关联工具调用的 input(工具调用被过滤时,取 path/command 做精简显示) */
  input?: Record<string, unknown>;
}

type Block = TextBlock | ThinkingBlock | ToolGroupBlock | SystemBlock | ToolResultOnlyBlock;

// ── buildBlocks: merge consecutive events of the same type ──

export function buildBlocks(
  entries: StreamEntry[],
  keyPrefix = "",
  toolInputs?: Map<string, Record<string, unknown>>,
): Block[] {
  const blocks: Block[] = [];
  let textBuf = "";
  let thinkBuf = "";
  let toolBuf: ToolItem[] = [];
  let sysBuf = "";
  // 预扫描:本批 entries 中已到达的 tool_result id 集合——tool_use 的 result 可能因文本分隔
  // 被拆到独立 tool-result-only 块(组内关联不到),但执行已完成,不得显示转圈
  const resultIds = new Set<string>();
  const imagePaths = new Map<string, string>();
  const durations = new Map<string, number>();
  const nestedResults = new Map<string, NestedToolCalls>();
  for (const e of entries) {
    if (e.kind === "tool_result" && e.toolUseId) resultIds.add(e.toolUseId);
    if (e.kind === "tool_result" && e.imagePath) imagePaths.set(e.toolUseId, e.imagePath);
    if (e.kind === "tool_result" && e.durationMs !== undefined) durations.set(e.toolUseId, e.durationMs);
    if (e.kind === "tool_result" && e.nestedCalls) nestedResults.set(e.toolUseId, e.nestedCalls);
  }

  const flushText = () => { if (textBuf) { blocks.push({ kind: "text", text: textBuf.trim(), keyPrefix }); textBuf = ""; } };
  const flushThink = () => { if (thinkBuf) { blocks.push({ kind: "thinking", text: thinkBuf.trim() }); thinkBuf = ""; } };
  const flushTool = () => { if (toolBuf.length) { blocks.push({ kind: "tool-group", items: [...toolBuf] }); toolBuf = []; } };
  const flushSys = () => { if (sysBuf) { blocks.push({ kind: "system", message: sysBuf.trim() }); sysBuf = ""; } };

  for (const e of entries) {
    if (e.kind === "text") { flushThink(); flushTool(); flushSys(); textBuf += (textBuf ? "\n" : "") + e.text; }
    else if (e.kind === "thinking") { flushText(); flushTool(); flushSys(); thinkBuf += (thinkBuf ? "\n" : "") + e.text; }
    else if (e.kind === "system") { flushText(); flushThink(); flushTool(); sysBuf += (sysBuf ? "\n" : "") + e.message; }
    else if (e.kind === "tool_use") { flushText(); flushThink(); flushSys(); toolBuf.push({ name: e.name, input: e.input, id: e.id, pending: !(e.id && resultIds.has(e.id)), durationMs: e.id ? durations.get(e.id) : undefined, imagePath: e.id ? imagePaths.get(e.id) : undefined, nestedCalls: (e.id && nestedResults.get(e.id)) || e.nestedCalls }); }
    else if (e.kind === "tool_result") {
      // 按 toolUseId 关联结果到对应工具调用块;无匹配(工具调用被过滤/未显示)时单独渲染
      const target = [...toolBuf].reverse().find((t) => t.id === e.toolUseId);
      if (target) {
        target.result = e.content;
        target.presentation = e.presentation ?? toolPresentation(e.content, undefined, e.isError);
        target.resultError = e.isError;
      } else {
        flushText(); flushThink(); flushTool();
        // 工具调用被过滤:从完整 input 查找表取 file_path(语言推断)
        const inp = toolInputs?.get(e.toolUseId);
        const fp = inp ? (inp.file_path ?? inp.path) : undefined;
        blocks.push({
          kind: "tool-result-only",
          durationMs: e.durationMs, imagePath: e.imagePath,
          content: e.content,
          presentation: e.presentation ?? toolPresentation(e.content, undefined, e.isError),
          isError: e.isError,
          name: e.name,
          filePath: typeof fp === "string" ? fp : undefined,
          input: inp,
        });
      }
    }
    else if (e.kind === "tool_output") {
      // 命令执行中的累积输出:关联到同组工具项。不 flush——输出到达不应打断工具分组
      const target = [...toolBuf].reverse().find((t) => t.id === e.toolUseId);
      if (target) target.liveOutput = e.text;
    }
    else if (e.kind === "error") { flushText(); flushThink(); flushTool(); blocks.push({ kind: "system", message: e.data }); }
    else if (e.kind === "exit") { flushAll(); /* suppress — user doesn't need to see process exit code */ }
    else { flushAll(); }
  }
  flushAll();

  function flushAll() { flushText(); flushThink(); flushTool(); flushSys(); }

  return blocks;
}

// ── Tool family grouping ─────────────────────────────

function toolFamily(name: string): string {
  if (/^(Edit|Write|Read)$/i.test(name)) return "file";
  if (/^Bash$/i.test(name)) return "bash";
  if (/^(Glob|Grep)$/i.test(name)) return "search";
  if (/^(WebSearch|WebFetch)$/i.test(name)) return "web";
  return "other";
}

const FAMILY_LABELS: Record<string, string> = { get file() { return uiText("ui.ChatBlocks.fileOperation"); }, get bash() { return uiText("ui.ChatBlocks.runCommand"); }, get search() { return uiText("ui.ChatBlocks.search"); }, get web() { return uiText("ui.ChatBlocks.network"); }, get other() { return uiText("ui.ChatBlocks.tool"); } };

/** 代码块语言 → 准确显示名;不在表内/无法准确识别 → TEXT */
const LANG_LABELS: Record<string, string> = {
  js: "JavaScript", javascript: "JavaScript", jsx: "JSX",
  ts: "TypeScript", typescript: "TypeScript", tsx: "TSX",
  py: "Python", python: "Python",
  sh: "Shell", shell: "Shell", bash: "Bash", zsh: "Zsh",
  dart: "Dart",
  html: "HTML", htm: "HTML", css: "CSS", scss: "SCSS", sass: "Sass", less: "Less",
  json: "JSON", yaml: "YAML", yml: "YAML", toml: "TOML", xml: "XML", ini: "INI",
  c: "C", cpp: "C++", "c++": "C++", "c#": "C#", cs: "C#", "objective-c": "Objective-C",
  go: "Go", golang: "Go",
  java: "Java",
  kotlin: "Kotlin", kt: "Kotlin",
  swift: "Swift",
  rust: "Rust", rs: "Rust",
  ruby: "Ruby", rb: "Ruby",
  php: "PHP",
  sql: "SQL",
  markdown: "Markdown", md: "Markdown",
  vue: "Vue", svelte: "Svelte",
  dockerfile: "Dockerfile", makefile: "Makefile",
  mermaid: "Mermaid",
  plaintext: "Plain Text", text: "Text",
};

// ── Block rendering ──────────────────────────────────

// 3.7 流式性能:文本块渲染拆成「静态段」与「流式段」。
//  - 静态段(完整内容/非尾块):parse 结果按 content 缓存,重渲染同内容不重跑 marked/DOMPurify
//  - 流式尾块:rAF 帧合并 + 已渲染前缀冻结,每帧只 parse 新增的开放尾部(不再每帧全文重 parse)
//    完成态输出与静态全文 parse 一致(冻结边界=段落边界/闭合围栏,不切断跨段 markdown 结构)

// 引用定义可能晚于使用它的段落到达，已冻结的正文也需要接收更新。
const MarkdownReferences = createContext<Links | undefined>(undefined);

/** markdown 单段 HTML 渲染(parse 按 content 字符串缓存);管线与编辑器预览共用(见 lib/markdown)。
 *  fadeTail > 0 时把末尾这几个可见字符包成渐隐 span(流式尾块专用,见 fadeTailChars)。 */
const MarkdownHtml = memo(function MarkdownHtml({ content, fadeTail }: { content: string; fadeTail?: number }): JSX.Element {
  const openFile = useContext(ChatFileLinkContext);
  const definitions = useContext(MarkdownReferences);
  const references = definitions && content.includes("[") ? definitions : undefined;
  const fileLinks = !!openFile;
  // 普通段落直接更新文本节点，含 Markdown、自动链接或 HTML 的内容仍走完整净化管线。
  const plain = !!fadeTail && !!content && !/^[\s+=>-]|[\r\n\x60*_[\]\\|<>#~&@:]|^\d+[.)]\s|\bwww\./iu.test(content);
  const inner = useMemo(() => {
    if (plain) return null;
    const raw = measureChatMarkdown(() => renderMarkdownToHtml(content, { fileLinks, references }));
    return { __html: fadeTail ? fadeTailChars(raw, fadeTail) : raw };
  }, [plain, content, fadeTail, fileLinks, references]);
  if (inner) return <div className="chat-markdown-part" dangerouslySetInnerHTML={inner}
    onClick={openFile && (event => {
      const anchor = inlineFileAnchor(event.target);
      if (!anchor) return;
      event.preventDefault();
      const path = anchor.dataset.chatFilePath;
      if (path) openFile(path, chatFileLine(anchor));
    })}
    onAuxClick={openFile && (event => {
      if (inlineFileAnchor(event.target)) event.preventDefault();
    })} />;
  const [head, end] = splitTailText(content.trimEnd(), fadeTail!);
  return <div className="chat-markdown-part"><p>{head}<span className="stream-tail-fade">{end}</span></p></div>;
});

function inlineFileAnchor(target: EventTarget): HTMLAnchorElement | null {
  return target instanceof Element
    ? target.closest<HTMLAnchorElement>(chatFileLinkSelector)
    : null;
}

type MdRawPart = { start: number; type: "html" | "code"; content: string; lang?: string; preview?: boolean; diagram?: boolean; openFence?: boolean };

/** 只在新增的正文中查找定义。沿用 marked 的块级规则及首个定义，避免把代码示例当成目标。 */
function collectReferences(parts: MdRawPart[], previous?: Links): Links | undefined {
  let next: Links | undefined;
  for (const part of parts) {
    if (part.type !== "html") continue;
    const definitions = chatLinkDefinitions(part.content);
    if (!definitions) continue;
    for (const [key, value] of Object.entries(definitions)) {
      if (previous?.[key]) continue;
      next ??= Object.assign(Object.create(null) as Links, previous);
      next[key] ??= value;
    }
  }
  return next ?? previous;
}

function fenceLanguage(raw: string | undefined): string {
  const key = raw?.toLowerCase() ?? "";
  return Object.hasOwn(LANG_LABELS,key) ? LANG_LABELS[key]! : "TEXT";
}
function isPlainFence(language: string | undefined): boolean {
  const label=language?.toLowerCase();
  return !label || label==="text" || label==="plain text";
}

/** 代码块(memo:同内容重渲染不重建——流式中已完成代码块不再变化) */
const CodeBlock = memo(function CodeBlock({ language, children, preview, diagram, openFence }: { language?: string; children: string; preview?: boolean; diagram?: boolean; openFence?: boolean }): JSX.Element {
  useUiLocale();
  const [copied, setCopied] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const openHtml = useContext(ProjectHtmlContext);
  const [expanded, setExpanded] = useState(false);
  const workView = useContext(WorkView);
  const handleCopy = () => {
    navigator.clipboard.writeText(children).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch(() => {});
  };
  if (isPlainFence(language)) return <PlainFenceBlock text={children} copied={copied} onCopy={handleCopy} streaming={openFence} />;
  // 未闭合的代码从第一行起预留标题栏，不让半屏代码在收到闭合标记时突然消失。
  const lines = workView ? (children.match(/\n/g)?.length ?? 0) + (children.endsWith("\n") ? 0 : 1) : 0;
  const foldable = workView && !diagram && (openFence || lines > 4 || children.length > 240);
  const code = (
      <pre className="m-0 px-3 py-2 overflow-x-auto x-thin-scroll leading-relaxed font-mono text-text-primary whitespace-pre" style={{ background: 'var(--color-code-block-bg)', fontSize: "var(--text-detail)" }}>
        <code>{children}</code>
      </pre>
  );
  return (
    <div className="not-prose mt-1.5 mb-1 rounded-[var(--radius-lg)] border border-border overflow-hidden">
      <div className={`flex items-center justify-between gap-2 px-3 py-1${!foldable || expanded ? " border-b border-border" : ""}`} style={{ background: 'var(--color-code-block-header)' }}>
        {foldable ? <button type="button" className="work-code-toggle" aria-expanded={expanded} onClick={() => {
          workView.onInspect?.();
          setExpanded(value => !value);
        }}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m6 3 5 5-5 5" stroke="currentColor" strokeWidth="1.5" /></svg>
          <span>{language}</span>
          <span className="text-text-muted tabular-nums">{uiText("workChat.codeLines", { count: lines })}</span>
        </button> : <span className="text-text-muted tracking-wider" style={{ fontSize: "var(--text-caption)" }}>{language || "TEXT"}</span>}
        <div className="flex items-center gap-3" style={{ fontSize: "var(--text-caption)" }}>
          {preview && <button type="button" className="text-accent hover:underline" onClick={() => openHtml ? openHtml(children) : setPreviewing(true)}>{uiText("chatHtmlPreview.open")}</button>}
          <button type="button" onClick={handleCopy} className="text-text-secondary hover:text-text-primary transition-colors">
            {copied ? uiText("common.copied") : uiText("common.copy")}
          </button>
        </div>
      </div>
      {diagram && <ChatDiagram key={children} source={children} />}
      {diagram && <details className="border-t border-border"><summary className="cursor-pointer px-3 py-1 text-xs text-text-secondary">{uiText("diagram.source")}</summary>{code}</details>}
      {!diagram && (!foldable || expanded) && code}
      {previewing && preview && <ChatHtmlPreview html={children} onClose={() => setPreviewing(false)} />}
    </div>
  );
});

/** 围栏代码提取 + 分段(原 TextBlockView html useMemo 逻辑抽出,静态/流式共用)。
 *  流式下未闭合围栏(```lang\n 已出现但无闭合)提前按代码块渲染——
 *  避免闭合瞬间整段跳变(用户感知的"闪一下") */
function splitMarkdownParts(text: string, streaming: boolean): MdRawPart[] {
  const parts: MdRawPart[] = [];
  // 隔开围栏的空行不生成空容器，否则流式冻结时会多出一段正文间距。
  const appendMarkdown = (start: number, end: number) => {
    const content = text.slice(start, end);
    if (content.trim()) parts.push({ start, type: "html", content });
  };
  const codeRegex = /```([\w+#-]*)\r?\n([\s\S]*?)```/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = codeRegex.exec(text)) !== null) {
    appendMarkdown(lastIdx, match.index);
    const lang = fenceLanguage(match[1]);
    const raw = match[2]!;
    parts.push({
      start:match.index, type: "code",
      lang,
      diagram: match[1]?.toLowerCase() === "mermaid",
      preview: match[1]?.toLowerCase() === "html" && /\n[ \t]*$/.test(match[2]!),
      // Keep content whitespace in text excerpts; only remove the newline that introduces the closing fence.
      content: isPlainFence(lang) ? raw.replace(/\r?\n$/, "") : raw.replace(/^\n+/, "").replace(/\n+$/, ""),
    });
    lastIdx = match.index + match[0].length;
  }
  if (streaming && lastIdx < text.length) {
    const tail = text.slice(lastIdx);
    const openAt = tail.indexOf("```");
    if (openAt !== -1) {
      const open = tail.slice(openAt).match(/^```([\w+#-]*)\r?\n([\s\S]*)$/);
      if (open) {
        appendMarkdown(lastIdx, lastIdx + openAt);
        const lang = fenceLanguage(open[1]);
        parts.push({
          start:lastIdx+openAt, type: "code",
          lang,
          openFence: true,
          content: isPlainFence(lang) ? open[2]! : open[2]!.replace(/^\n+/, ""),
        });
        return parts;
      }
    }
  }
  appendMarkdown(lastIdx, text.length);
  return parts;
}

/** 单段渲染成元素(key 由调用方保证稳定唯一)。fadeChars 只对 html 段有意义——
 *  流式尾块的最后一段传进来，让它的末尾几个字符渐隐 */
function renderMdPart(p: MdRawPart, key: string, fadeChars?: number): JSX.Element {
  return p.type === "code"
    ? <CodeBlock key={key} language={p.lang} preview={p.preview} diagram={p.diagram} openFence={p.openFence}>{p.content}</CodeBlock>
    : <MarkdownHtml key={key} content={p.content} fadeTail={fadeChars} />;
}

/** 在 [from, text.length) 里找最靠后的「可安全冻结」前缀终点。
 *  安全 = 段落边界(空行后)且未切断未闭合围栏;两侧同属一个列表(松列表可跨空行
 *  延续,空行后跟列表项/缩进续行会合并进前一块)时不冻结——只有已确定的块才固化。
 *  返回 from 表示尚无已稳定前缀(整个尾部仍是开放内容)。 */
function findStableEnd(text: string, from: number): number {
  const len = text.length;
  let end = from;
  let fence = "";
  // 自上一个冻结边界以来当前块是否为列表(列表跨空行继续时边界必须后延)
  let curList = false;
  let candidate = -1; // 最近空行后下一个内容行的起点(=冻结候选)
  let pos = from;
  while (pos < len) {
    const nl = text.indexOf("\n", pos);
    if (nl === -1) break; // 末行尚无换行(内容未完):不分类/不置冻结,等它写完再定
    const raw = text.slice(pos, nl);
    const isBlank = raw.trim() === "";
    if (isBlank) {
      if (!fence) candidate = nl + 1;
    } else {
      const isMarker = /^\s{0,3}(?:[-+*]|\d{1,9}[.)])\s/.test(raw);
      const indented = /^\s{2,}/.test(raw);
      if (candidate >= 0 && !fence) {
        // 空行前的块已完结;若它是列表且新块以列表项/缩进续行开头 → 同属一个松列表,暂不冻结
        const merges = curList && (isMarker || indented);
        if (!merges) { end = Math.max(end, candidate); curList = false; }
        candidate = -1;
      }
      // 波浪线围栏由 marked 渲染，也不能从中间冻结，否则示例中的定义会泄漏到正文。
      const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
      if (!fence && marker) { fence = marker; candidate = -1; }
      else if (fence && marker?.startsWith(fence) && raw.trim() === marker) fence = "";
      // 块级列表跟踪:列表标记行使本块成为列表;普通非缩进行结束列表
      if (isMarker) curList = true;
      else if (!indented) curList = false;
    }
    pos = nl + 1;
  }
  // 尾随空行:末段已结束可冻结——但末块若是列表(可能继续)则留作开放尾部,等下个非列表块
  if (candidate >= 0 && !fence && !curList) end = Math.max(end, candidate);
  return end;
}

/** 流式增量构建:冻结已稳定前缀(只 parse 一次),开放尾部每帧重 parse。
 *  cache 持有 frozen 元素(跨帧复用),disp 为当前展示内容。 */
const LARGE_STREAM_CODE_CHARS = 8192;
const LARGE_STREAM_CODE_INTERVAL_MS = 64;

interface StreamCache { covered: number; coveredText: string; els: JSX.Element[]; largeOpenCode: boolean; references?: Links; }
interface StreamDisp { text: string; els: JSX.Element[]; references?: Links; }

function buildStreamDisp(text: string, cache: StreamCache | null, prefix: string, tail?: boolean): { disp: StreamDisp; cache: StreamCache } {
  // 内容帧快照原则上只增(累计全文);若回退/改写(非纯追加)→ 前缀缓存失效,整体重建
  const reset = !cache || !text.startsWith(cache.coveredText);
  const covered0 = reset ? 0 : cache.covered;
  const end = findStableEnd(text, covered0);
  const els = reset ? [] : [...cache.els];
  let references = reset ? undefined : cache.references;
  if (end > covered0) {
    // 冻结区段:边界在段落/闭合围栏之后,按静态规则分段并固化为元素(此后不再变化)
    const parts = splitMarkdownParts(text.slice(covered0, end), false);
    references = collectReferences(parts, references);
    for (const p of parts) els.push(renderMdPart(p, `${prefix}:${p.type}:${covered0+p.start}`));
  }
  const covered = Math.max(covered0, end);
  // 开放尾部:每帧只 parse 这段(通常 1 个未完段落/未闭合围栏)。
  // 尾部元素**不进 cache**——它每帧都要重建,若随 cache 复用会在下一帧被当成已冻结
  // 内容保留,与新建的尾部叠加,表现为同一句话逐帧累积(逐字重复)。
  const dispEls = [...els];
  const tailParts = splitMarkdownParts(text.slice(covered), true);
  tailParts.forEach((p, idx) => {
    // 末尾渐隐只给**最后一段**：同一尾部里更靠前的段后面还有内容，不是"正在写的位置"。
    // 若最后一段是未闭合围栏（code），renderMdPart 会忽略它——代码块不做字符级淡出
    const fade = tail && idx === tailParts.length - 1 ? TAIL_FADE_CHARS : undefined;
    dispEls.push(renderMdPart(p, `${prefix}:${p.type}:${covered+p.start}`, fade));
  });
  const lastPart = tailParts.at(-1);
  const largeOpenCode = lastPart?.type === "code" && !!lastPart.openFence && lastPart.content.length >= LARGE_STREAM_CODE_CHARS;
  return {
    disp: { text, els: dispEls, references: collectReferences(tailParts, references) },
    cache: { covered, coveredText: text.slice(0, covered), els, largeOpenCode, references },
  };
}

/** 只对正在增长的尾块分帧，原始消息不排队，复制、中断和结束始终能拿到完整快照。 */
function BurstMarkdown({ text, prefix, tail, streaming }: { text: string; prefix: string; tail?: boolean; streaming?: boolean }): JSX.Element {
  const cacheRef = useRef<StreamCache | null>(null);
  const [disp, setDisp] = useState<StreamDisp>(() => {
    if (!streaming) return { text, els: [] };
    const built = buildStreamDisp(text, null, prefix, tail);
    cacheRef.current = built.cache;
    return built.disp;
  });
  const shown = useRef({ text: disp.text, prefix, tail, streaming });
  const latest = useRef({ text, prefix, tail, streaming });
  const raf = useRef<number | null>(null);
  const lastPaint = useRef(-Infinity);
  const burst = useRef<ProseBurst | undefined>(undefined);
  const cadence = useRef({ last: 0, windowMs: 76 });
  useLayoutEffect(() => {
    const incoming = latest.current;
    latest.current = { text, prefix, tail, streaming };
    if (incoming.text !== text) {
      const now = performance.now();
      const prev = cadence.current;
      cadence.current = { last: now, windowMs: prev.last ? packetWindow(prev.windowMs, now - prev.last) : 76 };
      burst.current = undefined;
    }
    if (!streaming) {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
      raf.current = null;
      cacheRef.current = null;
      burst.current = undefined;
      shown.current = latest.current;
      return;
    }
    const paint = (now: number) => {
      raf.current = null;
      const next = latest.current, old = shown.current;
      if (!next.streaming || (old.streaming && old.text === next.text && old.tail === next.tail && old.prefix === next.prefix)) return;
      const largeOpenCode = cacheRef.current?.largeOpenCode;
      // Coalesce updates to expensive live code before scanning the tail or
      // building React elements. Corrections and fence boundaries paint immediately.
      if (largeOpenCode && old.streaming && old.tail && next.tail && old.prefix === next.prefix &&
        !document.hidden && now - lastPaint.current < LARGE_STREAM_CODE_INTERVAL_MS &&
        next.text.startsWith(old.text) && !next.text.includes("```", old.text.length - 2)) {
        raf.current = requestAnimationFrame(paint);
        return;
      }
      const smooth = next.tail && old.tail && old.streaming && old.prefix === next.prefix &&
        !largeOpenCode && !document.hidden && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (!smooth) burst.current = undefined;
      else burst.current ??= planProseBurst(old.text, next.text, now, cadence.current.windowMs);
      const frameText = burst.current ? burstFrame(burst.current, now) : next.text;
      if (frameText !== old.text || next.tail !== old.tail || old.prefix !== next.prefix || !old.streaming) {
        const built = buildStreamDisp(frameText, old.prefix === next.prefix ? cacheRef.current : null, next.prefix, next.tail);
        cacheRef.current = built.cache;
        shown.current = { ...next, text: frameText };
        lastPaint.current = now;
        setDisp(built.disp);
      }
      if (frameText !== next.text) raf.current = requestAnimationFrame(paint);
      else burst.current = undefined;
    };
    const old = shown.current;
    if (!old.streaming || !tail || old.prefix !== prefix || !text.startsWith(old.text) || document.hidden) {
      if (raf.current !== null) cancelAnimationFrame(raf.current);
      paint(performance.now());
    } else if (raf.current === null && (old.text !== text || old.tail !== tail)) {
      raf.current = requestAnimationFrame(paint);
    }
  }, [text, prefix, tail, streaming]);
  useLayoutEffect(() => () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    burst.current = undefined;
  }, []);
  const full = useMemo(() => {
    if (streaming) return null;
    const parts = splitMarkdownParts(text, false);
    return {
      els: parts.map(p => renderMdPart(p, `${prefix}:${p.type}:${p.start}`)),
      references: parts.length > 1 ? collectReferences(parts) : undefined,
    };
  }, [streaming, text, prefix]);
  const { els, references } = full ?? disp;
  return <MarkdownReferences.Provider value={references}>{els}</MarkdownReferences.Provider>;
}

/** 文本块。tail = 流式中且本块是消息尾块（正文正在逐字增长）：末尾几个可见字符渐隐
 *  （见 lib/markdown 的 fadeTailChars）。判据必须用"尾块"而不是 streaming——同一条流式消息里
 *  前面的正文块早已写完，它们同样走流式渲染，若按 streaming 加渐隐会让已完成的内容末端也发虚。 */
export function TextBlockView({ block, streaming, tail }: { block: TextBlock; streaming?: boolean; tail?: boolean }): JSX.Element {
  const prefix = block.keyPrefix || "md";
  return (
    <div className={MARKDOWN_PROSE_CLASS}>
      <BurstMarkdown text={block.text} prefix={prefix} tail={tail} streaming={streaming} />
    </div>
  );
}

function ThinkingBlockView({ block, active, initiallyExpanded = false }: { block: ThinkingBlock; active?: boolean; initiallyExpanded?: boolean }): JSX.Element {
  useUiLocale();
  const spinner = useIndicatorTransition(active ? "thinking" : null);
  // Thinking never opens by itself: execution status is the live indicator; readers opt in per block.
  const [open, setOpen] = useState(initiallyExpanded);
  const { bodyMounted, toggle: toggleFold } = useFoldBody(open, setOpen);
  const boxRef = useRef<HTMLDivElement>(null);
  // 自动贴底跟随:用户滚离底部(dist>8)暂停,回底恢复(对齐 OutputWindow 交互)
  const autoScrollRef = useRef(true);
  /** 最近一次用户输入时间(wheel/touch/按下)：只有用户真的滚过才允许改变跟随状态
   *  （判定与聊天页一致，见 chat-utils 的 followDecision 注释——**不要**再加"自己贴底后
   *  的保护窗口"：流式时每帧都在贴底，那道窗口会吞掉用户滚动，表现为"强制锁底滚不动"） */
  const lastUserInputRef = useRef(0);
  const markUserInput = (): void => { lastUserInputRef.current = Date.now(); };

  // 内容增长自动贴底;手动展开(查看历史)从顶部看——开头是新思考,底部跟随无意义
  useEffect(() => {
    const el = boxRef.current;
    if (!el || !open) return;
    if (autoScrollRef.current) el.scrollTop = el.scrollHeight;
  }, [block.text, open]);

  const onScroll = (): void => {
    const el = boxRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    // 判定与聊天页一致（chat-utils 的 followDecision）：用户输入后 500ms 内的变化才算滚动意图；
    // 程序性贴底（无用户输入）不参与判定 —— 这样自己的滚动不会把跟随锁死
    const decision = followDecision({
      distFromBottom,
      msSinceUserInput: Date.now() - lastUserInputRef.current,
    });
    if (decision !== undefined) autoScrollRef.current = decision;
  };

  const toggle = (): void => {
    autoScrollRef.current = false; // 手动查看时保留阅读位置
    toggleFold();
  };

  // 思考仍在增长(active)时,末尾几个可见字符渐隐——只给这几个字包一层 span。
  // 只能做到"内容末尾"而不是"视口末尾":好在思考区有自动贴底跟随,末尾就是可见底边
  const [thinkHead, thinkFade]: [string, string] = active
    ? splitTailText(block.text, TAIL_FADE_CHARS)
    : [block.text, ""];

  return (
    // 融入气泡式(非独立卡片):无外框——标题行中性灰文字,内容区左竖线 + 比气泡深一档底色
    <div className="mt-1.5 mb-1">
      <button
        onClick={toggle}
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 py-0.5 text-left rounded-[var(--radius-lg)] transition-colors group"
      >
        {/* 大脑图标(Lucide brain)——思考块标识,与输入卡片思考等级图标统一 */}
        <ThinkingIcon width="13" height="13" className="shrink-0 text-[var(--color-tool-title)] group-hover:text-text-primary transition-colors" />
        <span
          className="text-[var(--color-tool-title)] group-hover:text-text-primary uppercase tracking-wider font-semibold transition-colors"
          style={{ fontSize: "var(--text-caption)" }}
        >{uiText("ui.ChatBlocks.thinking")}</span>
        {/* 思考中指示:active(流式尾块)时转圈——原「…」三点换更明确的活动反馈 */}
        {spinner.shown && (
          <span ref={spinner.ref} className="activity-indicator" data-mode="thinking"
            data-exiting={spinner.exiting ? "" : undefined} aria-hidden="true">
            <svg className="animate-spin text-accent" width="12" height="12" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.25" />
              <path d="M14 8a6 6 0 00-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </span>
        )}
        {/* 折叠箭头在文字右侧:展开时常显 ▼(向下),折叠态 hover 才出现 >(提示可展开) */}
        <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={`w-2.5 h-2.5 shrink-0 text-[var(--color-tool-title)] group-hover:text-text-primary motion-surface ${open ? "rotate-90 opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`}>
          <path d="M3.5 2l3 3-3 3"/>
        </svg>
      </button>
      {/* 展开动画:grid-rows 0fr↔1fr 平滑展开/收起。折叠时 body 不渲染(bodyMounted)——
          思考内容不参与气泡宽度计算;收起时 0fr 过渡播放完才卸载,宽度随动画收窄 */}
      {bodyMounted && (
      <div inert={!open} className="md-fold">
        <div className="overflow-hidden">
          {/* 展开区:纯色块(无左竖线),底色比气泡深一档;封顶 6 行超出滚动(溢出时外层 1fr 轨匹配内层 maxHeight) */}
          <div
            ref={boxRef}
            onScroll={onScroll}
            onWheel={markUserInput}
            onTouchStart={markUserInput}
            onMouseDown={markUserInput}
            className="msg-process-detail overflow-y-auto overscroll-contain rounded-[var(--radius-lg)] mt-[5px] mb-[3px]"
            style={{
              background: "var(--thinking-body)",
              maxHeight: "calc(var(--text-detail) * 9.75 + 12px)", // 6 行文字 + pre 上下 padding 12px
            }}
          >
            <pre className="px-3 py-1.5 text-text-secondary font-mono whitespace-pre-wrap leading-[1.625]" style={{ fontSize: "var(--text-detail)" }}>{thinkHead}{thinkFade && <span className="stream-tail-fade">{thinkFade}</span>}</pre>
          </div>
        </div>
      </div>
      )}
    </div>
  );
}


function ToolGroupView({ block, streaming, initiallyExpanded = false }: { block: ToolGroupBlock; streaming?: boolean; initiallyExpanded?: boolean }): JSX.Element {
  const items = block.items;
  const [openChoice, setOpen] = useCodeToolDisclosure("group", items[0]?.id);
  // 失败不再触发默认展开：工具组默认折叠，失败状态仍由行内样式标出
  const open = openChoice ?? initiallyExpanded;
  // 展开区内容挂载控制:折叠时 body 不渲染,宽度不被隐藏内容撑开(见 useFoldBody)
  const fold = useFoldBody(open, setOpen);
  if (items.length === 1) {
    return <SingleToolCard item={items[0]!} streaming={streaming} initiallyExpanded={initiallyExpanded} />;
  }
  // Group by family for summary
  const families = new Map<string, number>();
  for (const item of items) { const f = toolFamily(item.name); families.set(f, (families.get(f) || 0) + 1); }
  const summary = Array.from(families.entries()).map(([f, c]) => `${FAMILY_LABELS[f] || f} ×${c}`).join(", ");

  return (
    // 融入气泡式(非独立卡片):标题行无边框,展开区左竖线 + 深一档底(对齐思考块/单工具卡)
    <div className="mt-1.5 mb-1">
      <div
        role="button"
        tabIndex={0}
        onClick={fold.toggle}
        aria-expanded={open}
        onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fold.toggle(); } }}
        className="flex w-fit items-center gap-1.5 py-0.5 cursor-pointer select-none group"
      >
        <span className="text-[var(--color-tool-title)] group-hover:text-text-primary transition-colors" style={{ fontSize: "var(--text-caption)" }}>{summary}</span>
        {/* 执行中指示(组内任一项 pending 且本行正在增长):折叠时子卡转圈不可见,标题行给反馈 */}
        {streaming && items.some((i) => i.pending) && (
          <svg className="animate-spin text-accent" width="12" height="12" viewBox="0 0 16 16" fill="none">
            <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.25" />
            <path d="M14 8a6 6 0 00-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        )}
        {/* 折叠箭头在文字右侧(对齐思考块):展开常显 ▼(旋转朝下),折叠态 hover 才出现 > */}
        <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={`w-2.5 h-2.5 shrink-0 text-[var(--color-tool-title)] group-hover:text-text-primary motion-surface ${open ? "rotate-90 opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`}>
          <path d="M3.5 2l3 3-3 3"/>
        </svg>
      </div>
      {/* 展开动画:grid rows 0fr↔1fr 高度过渡;宽度块级自适应——气泡内其他内容更宽则铺满,
          组内容更宽则撑开气泡;折叠时 body 不渲染(bodyMounted)宽度零贡献 */}
      {fold.bodyMounted && (
      <div inert={!open} className="md-fold">
        <div className="overflow-hidden min-w-0">
          {/* 组展开容器:深色块 padding 左右 8px + 上下 1px(用户确认:上下边距主要由工具行自身 mt/mb 贡献,
              容器 padding 只做微调,2px→1px 后视觉仍均匀);折叠时高度 0 背景自然不可见 */}
          <div className="msg-process-detail mt-[2px] rounded-[var(--radius-lg)] space-y-0.5" style={{ background: "var(--thinking-body)", padding: "1px 8px" }}>
            {items.map((item, i) => (
              <SingleToolCard key={i} item={item} streaming={streaming} initiallyExpanded={initiallyExpanded} />
            ))}
          </div>
        </div>
      </div>
      )}
    </div>
  );
}

/** diff 行渲染:以 - 开头的行红、+ 开头绿、@@/上下文中性;红绿只做背景+加减号,文字保持语法高亮色(对齐 cc) */
function DiffLine({ line, lang, segments, lineNoWidth, numbered }: { line: string; lang?: string; segments?: Array<{ text: string; color?: string }> | null; lineNoWidth?: number; numbered: boolean }): JSX.Element {
  if (line.startsWith("+")) {
    return (
      <div className="bg-[var(--color-diff-add)] px-2 -mx-2">
        <HighlightedCode code={line.slice(1)} lang={lang} segments={segments} prefix="+" prefixClass="text-success" lineNoWidth={lineNoWidth} numbered={numbered} />
      </div>
    );
  }
  if (line.startsWith("-")) {
    return (
      <div className="bg-[var(--color-diff-del)] px-2 -mx-2">
        <HighlightedCode code={line.slice(1)} lang={lang} segments={segments} prefix="-" prefixClass="text-danger" lineNoWidth={lineNoWidth} numbered={numbered} />
      </div>
    );
  }
  if (line.startsWith("@@")) {
    return <div className="text-text-muted px-2 -mx-2">{line}</div>;
  }
  // 上下文行:行号右对齐 + 中性色(不做语言高亮,对齐 cc)
  const ctxM = /^(\s*)(\d+)\s+(.*)$/.exec(line);
  if (ctxM && lineNoWidth) {
    const lineNo = ctxM[2]!.padStart(lineNoWidth);
    return <div className="px-2 -mx-2">{lineNo} <span className="text-text-muted">{ctxM[3]}</span></div>;
  }
  return <div className="px-2 -mx-2">{line}</div>;
}

/**
 * 变更行的 token 级高亮。
 * segments 已由 DiffView 批量 tokenize 传入;未传时(无语言)回退纯文本。
 * Pi 格式行首带行号(可含前导空格,"25 code" 或 " 6 code"),高亮时剥离;行号右对齐显示在加减号前。
 * 显示格式对齐 cc:"行号 + code"(行号灰色,加减号后跟空格)。
 */
function HighlightedCode({ code, lang, segments, prefix, prefixClass, lineNoWidth, numbered }: { code: string; lang?: string; segments?: Array<{ text: string; color?: string }> | null; prefix: string; prefixClass?: string; lineNoWidth?: number; numbered: boolean }): JSX.Element {
  // Pi 行号剥离:形如 "25 code" / " 6 code"(可含前导空格)
  const m = numbered ? /^\s*(\d+)\s+(.*)$/.exec(code) : null;
  const lineNo = m?.[1] ?? "";
  const bodyCode = m?.[2] ?? code;
  const lineNoPad = lineNoWidth && lineNo ? lineNo.padStart(lineNoWidth) : lineNo;
  const prefixEl = <span className={prefixClass}>{prefix}</span>;
  if (!lang || !segments) return <>{lineNoPad && <span className="text-text-muted">{lineNoPad}</span>} {prefixEl} {bodyCode}</>;
  return (
    <>
      {lineNoPad && <span className="text-text-muted">{lineNoPad}</span>} {prefixEl}{" "}
      {segments.map((s, i) => s.color
        ? <span key={i} style={{ color: s.color }}>{s.text}</span>
        : <span key={i}>{s.text}</span>)}
    </>
  );
}

// ── cc 风格 diff 渲染:标题行 + 变更统计 + hunk(多 hunk 每块 3 行上下文 + 省略号) ──

const DIFF_CONTEXT_LINES = 3;

interface DiffHunk {
  lines: string[];
}

/** 解析 diff 文本为 hunk 列表;Pi 格式的 ... 行保留为内容行(不参与分段);返回 null 表示非标准(回退完整渲染) */
function parseDiff(text: string): DiffHunk[] | null {
  const lines = text.split("\n");
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  for (const line of lines) {
    if (line.startsWith("@@")) {
      if (current) hunks.push(current);
      current = { lines: [line] };
    } else {
      if (!current) current = { lines: [] };
      current.lines.push(line);
    }
  }
  if (current) hunks.push(current);
  // 过滤纯空 hunk(整个 diff 无 @@ 且内容为空)
  return hunks.length > 0 ? hunks : null;
}

/** 统计 hunk 中新增/删除行数 */
function diffStats(hunks: DiffHunk[]): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const h of hunks) {
    for (const l of h.lines) {
      if (l.startsWith("+") && !l.startsWith("+++")) added++;
      else if (l.startsWith("-") && !l.startsWith("---")) removed++;
    }
  }
  return { added, removed };
}

/** 可见区间:全局最靠前的改动 -3 行 → 最后的改动 +3 行。
 *  区间内全量显示(hunk 之间的未改动行也保留),区间之外才省略——用户要「一段连续区间」,
 *  而非按 hunk 各自裁剪、hunk 之间插 ...。无改动行(纯上下文)返回 null → 全量。 */
function visibleDiffRange(lines: string[]): { from: number; to: number } | null {
  const changed: number[] = [];
  lines.forEach((l, i) => { if (l.startsWith("+") || l.startsWith("-")) changed.push(i); });
  if (changed.length === 0) return null;
  return {
    from: Math.max(0, changed[0]! - DIFF_CONTEXT_LINES),
    to: Math.min(lines.length - 1, changed[changed.length - 1]! + DIFF_CONTEXT_LINES),
  };
}

/** diff 视图(SubagentProcessView 弹层复用):统计可导出,hunk 直接渲染 */
export function DiffView({ text, filePath: fp, presentation, format = "numbered" }: { text: string; filePath?: string; presentation?: ToolPresentation; format?: "numbered" | "unified" }): JSX.Element {
  // 提取 "变更内容:" 后的 diff 体
  const numbered = format === "numbered";
  const body = numbered ? diffBody(text, presentation) : text;
  const hunks = parseDiff(body);
  // 语言推断:优先用工具 input 的 file_path(可靠),其次从 diff 文本的 ---/+++ 行
  let filePath = fp || "";
  if (!filePath) {
    for (const l of body.split("\n")) {
      if (l.startsWith("+++ b/") || l.startsWith("--- a/")) {
        filePath = l.replace(/^(--- a\/|\+\+\+ b\/)/, "").trim();
        break;
      }
    }
  }
  const lang = filePath ? inferLang(filePath) : undefined;

  // 渲染行 = 一段连续区间(首个改动 -3 → 末个改动 +3),区间内不再按 hunk 断开
  const allLines = hunks ? hunks.flatMap((h) => h.lines) : body.split("\n");
  const range = numbered ? visibleDiffRange(allLines) : null;
  const visibleLines = range ? allLines.slice(range.from, range.to + 1) : allLines;
  const headOmitted = !!range && range.from > 0;
  const tailOmitted = !!range && range.to < allLines.length - 1;

  // 行号列宽:所有行行号的最大位数,右对齐(对齐 cc gutter)
  const lineNoWidth = numbered ? visibleLines.reduce((w, l) => {
    if (l.startsWith("+") || l.startsWith("-")) {
      const m = /^[+-]\s*(\d+)/.exec(l);
      if (m?.[1]) w = Math.max(w, m[1].length);
    } else {
      const m = /^\s*(\d+)/.exec(l);
      if (m?.[1]) w = Math.max(w, m[1].length);
    }
    return w;
  }, 0) : 0;

  // 批量 tokenize 全部变更行(一次 warmup,消除逐行闪烁);剥离行号(Pi 格式可含前导空格)
  const [segmentsByLine, setSegmentsByLine] = useState<Array<Array<{ text: string; color?: string }> | null> | null>(null);
  const allCodes = visibleLines.map(line => {
    if (!line.startsWith("+") && !line.startsWith("-")) return "";
    const code = line.slice(1);
    return numbered ? code.replace(/^\s*\d+\s+/, "") : code;
  });
  const hasHighlight = !!lang && allCodes.some((c) => c);
  const codesKey = allCodes.join("|");
  useEffect(() => {
    if (!hasHighlight) { setSegmentsByLine(null); return; }
    let cancelled = false;
    tokenizeLines(allCodes, lang!).then((res) => {
      if (!cancelled) setSegmentsByLine(res);
    });
    return () => { cancelled = true; };
  }, [codesKey, lang, hasHighlight]);

  return (
    // 封顶 12 行(行高 1.625)超出滚动;px-2 与 DiffLine 的 -mx-2 抵消,保持原缩进
    <div
      className={`font-mono leading-relaxed overflow-y-auto overscroll-contain px-2${numbered ? "" : " whitespace-pre overflow-x-auto"}`}
      style={{ fontSize: "var(--text-code)", maxHeight: "calc(var(--text-code) * 19.5)" }}
    >
      {headOmitted && <div className="text-text-muted">...</div>}
      {visibleLines.map((l, idx) => (
        <DiffLine
          key={idx}
          line={l}
          lang={lang}
          segments={segmentsByLine?.[idx]}
          lineNoWidth={lineNoWidth}
          numbered={numbered}
        />
      ))}
      {tailOmitted && <div className="text-text-muted">...</div>}
    </div>
  );
}

/** diff 变更统计(add/remove 行数) */
function diffCount(text: string, presentation?: ToolPresentation): { added: number; removed: number } {
  const body = diffBody(text, presentation);
  const hunks = parseDiff(body);
  if (!hunks) return { added: 0, removed: 0 };
  return diffStats(hunks);
}

/** 从工具 input 提取文件路径(Pi edit 参数是 path,兼容 file_path) */
function editFilePath(item: ToolItem): string | undefined {
  const input = item.input;
  if (typeof input === "object" && input !== null) {
    const rec = input as Record<string, unknown>;
    const fp = rec.file_path ?? rec.path;
    if (typeof fp === "string") return fp;
  }
  return undefined;
}

/** 技术日志结果截断:超过 maxLines 只显示尾部 keep 行(完整输出见日志)——读文件等长输出是噪音,不铺给用户 */
function truncateResult(text: string, maxLines = 30, keep = 20): string {
  const lines = text.split("\n");
  if (lines.length <= maxLines) return text;
  return lines.slice(-keep).join("\n") + uiText("ui.ChatBlocks.outputTruncatedToTheLastLinesSee", { v0: keep });
}

function isToolFailure(item: ToolItem): boolean {
  return !!item.resultError && !isQuietSystemProtectionBlock(item.result, true, item.presentation)
    && !isFullAccessRequiredBlock(item.result, true, item.presentation);
}

/** 带行号格式化(等宽对齐):write 内容预览用,参照 cc 的显示方式 */
function numberLines(text: string): string {
  return text.split("\n").map((l, i) => `${String(i + 1).padStart(4)}  ${l}`).join("\n");
}

/** 提取 bash 命令文本(input 可能是纯字符串命令或 { command } 对象) */
function getBashCommand(input: unknown): string | undefined {
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    const c = (input as Record<string, unknown>).command;
    if (typeof c === "string") return c;
  }
  return undefined;
}

/** 提取 bash 动作标题(Mint 调用时填的 description)——缺失返回 undefined,标题行不显示 */
function getBashTitle(input: unknown): string | undefined {
  if (input && typeof input === "object") {
    const d = (input as Record<string, unknown>).description;
    if (typeof d === "string" && d.trim()) return d.trim();
  }
  return undefined;
}

/**
 * 工具标题图标(Lucide)——按工具名归类取图标(见 toolIconPaths 映射表)
 */
export function ToolIcon({ name }: { name: string }): JSX.Element | null {
  const paths = toolIconPaths(name);
  if (!paths) return null;
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
      {paths}
    </svg>
  );
}

/** MCP/技能类工具的展开区名称文本(标题行只显类别,具体名进展开区):
 *  - mcp__tavily__search → "tavily / search"(server / tool)
 *  - use_skill → "技能: xxx"；manage_skill → "技能: xxx"(create/update/delete 前缀)
 *  其他工具返回 null(展开区照常显示结果) */
function toolDetailLabel(item: ToolItem): string | null {
  const n = item.name.toLowerCase();
  const inp = (item.input ?? {}) as Record<string, unknown>;
  if (n.startsWith("mcp__")) {
    return item.name.replace(/^mcp__/, "").split("__").filter(Boolean).join(" / ");
  }
  if (n === "call_mcp_tool" && typeof inp.name === "string") {
    return inp.name.replace(/^mcp__/, "").split("__").filter(Boolean).join(" / ");
  }
  if (n === "search_mcp_tools") return typeof inp.server === "string" ? uiText("ui.ChatBlocks.find", { v0: inp.server }) : uiText("ui.ChatBlocks.findServer");
  if (n === "use_skill" || n === "import_skill") {
    const name = typeof inp.name === "string" ? inp.name : undefined;
    return name ? uiText("ui.ChatBlocks.skill", { v0: name }) : uiText("ui.ChatBlocks.skill2");
  }
  if (n === "manage_skill") {
    const action = typeof inp.action === "string" ? inp.action : undefined;
    const name = typeof inp.name === "string" ? inp.name : undefined;
    if (name) return uiText("ui.ChatBlocks.skill3", { v0: name, v1: action ? `（${action}）` : "" });
    if (action) return uiText("ui.ChatBlocks.skillManagement", { v0: action });
    return uiText("ui.ChatBlocks.skillManagement2");
  }
  const knowledge = knowledgeToolLabel(n, inp);
  if (knowledge) return knowledge;
  return null;
}

function SingleToolCard({ item, streaming, initiallyExpanded = false }: { item: ToolItem; streaming?: boolean; initiallyExpanded?: boolean }): JSX.Element {
  useUiLocale();
  const showFile = useProjectFile();
  const isDiffResult = (item.presentation ?? toolPresentation(item.result))?.kind === "edit_diff";
  const visualError = isToolFailure(item);
  const [inputChoice, setShowInput] = useCodeToolDisclosure("tool", item.id);
  const showInput = inputChoice ?? (initiallyExpanded || (item.name === "ask_user" && !visualError));
  // 展开区内容是否渲染:收起动画结束后卸载 body——折叠时隐藏内容不再撑开气泡宽度(仅高度隐藏时
  // 不可断行长行/diff 仍把宽度撑到展开态);展开时先挂载下一帧再播 grid 动画(见 useFoldBody)
  const fold = useFoldBody(showInput, setShowInput);

  const isPathTool = item.name === "edit" || item.name === "write" || item.name === "read";
  const diffStats_ = isDiffResult ? diffCount(item.result!, item.presentation) : null;
  // bash 命令文本(展开区分段展示用)
  const bashCmd = item.name === "bash" ? getBashCommand(item.input) : undefined;
  // bash 动作标题(标题行展示,由 Mint 调用时填;老会话无此字段则不显示)
  const bashTitle = item.name === "bash" ? getBashTitle(item.input) : undefined;
  // 输出优先用实时累积;增量未到达时回退到工具结果(内容即输出,可带退出码)——
  // 保证任何情况下展开都能看到命令输出,而不是只有命令本身
  const bashOutput = item.name === "bash" && visualError ? item.result || item.liveOutput
    : item.liveOutput || (item.name === "bash" ? item.result : undefined);
  // 文件工具 → 绝对路径 + 文件名(标题行只显文件名,链接点击在 tab 打开;悬停 title 提示完整路径)
  const filePath = item.name === "generate_image" ? item.imagePath : isPathTool ? editFilePath(item) : undefined;
  // 动作词:查 TOOL_LABELS 映射表(自定义工具各配中文名),MCP 标题只显「MCP」(不带工具二字),skill 类显示动作词
  const label = TOOL_LABELS[item.name.toLowerCase()]
    ?? (item.name.toLowerCase().startsWith("mcp__") ? "MCP" : uiText("ui.ChatBlocks.tool"));
  // MCP/技能类:展开区显示具体名(标题行保持类别;其余工具展开区照常显示结果)
  const detailLabel = toolDetailLabel(item);
  // 调用意图与具体名:只给 MCP 用(技能类的 detailLabel 自带"技能:"前缀,与动作词重复,暂不提上来)
  // 两个按需入口要一起算进来:toolDetailLabel 里给 search_mcp_tools 备了「查找 <server>」,
  // 漏掉它 → isMcp=false → titleDetail=null,那段就成了算出来却永不显示的死代码
  const isMcp = item.name.toLowerCase().startsWith("mcp__")
    || item.name === "call_mcp_tool" || item.name === "search_mcp_tools";
  const knowledgeDetail = ["memory", "experience"].includes(item.name.toLowerCase()) ? knowledgeToolLabel(item.name, item.input) : null;
  const titleDetail = isMcp ? detailLabel : knowledgeDetail !== label ? knowledgeDetail : null;
  // _intent 由模型填(仅 MCP——schema 是我们拼给模型看的那份,执行前已剥掉);
  // 取不到时回退到参数摘要,让老会话/漏填时也能看出做了什么。
  // web_search / web_fetch 同样填(它们的 _intent 是我们自己的内置工具加的,与 MCP 同一套机制);
  // 漏填时回退 query / url —— 搜了什么、抓了哪个站,比"搜索网页"这个动作词有信息量
  const showIntent = isMcp || item.name.toLowerCase() === "web_search" || item.name.toLowerCase() === "web_fetch";
  const brokerIntent = (item.input as Record<string, unknown> | undefined)?.intent;
  const toolIntent = showIntent ? (item.name === "call_mcp_tool" && typeof brokerIntent === "string"
    ? brokerIntent : intentFromInput(item.input)) : undefined;

  const openFile = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (filePath) showFile(filePath, baseName(filePath));
  };

  const contentErr = item.resultError;
  const fullAccessRequired = isFullAccessRequiredBlock(item.result, contentErr, item.presentation);
  const hasExpandable = item.name === "bash"
    ? (!!bashCmd || !!bashOutput)
    : !!item.result && (!contentErr || visualError);

  // read(查看)特例:文件内容已在链接中(点击文件名在 tab 打开即可看),结果不再展示、无需展开——
  // 只渲染「查看 + 文件链接」标题行(无折叠箭头/无展开区)
  if (item.name === "read" && !visualError) {
    return (
      <div className="mt-1.5 mb-1 flex items-center gap-1.5 group">
        <span className="shrink-0 flex items-center gap-1.5 min-w-0 text-[var(--color-tool-title)] group-hover:text-text-primary transition-colors">
          <ToolIcon name="read" />
          <span className="whitespace-nowrap" style={{ fontSize: "var(--text-caption)" }}>{TOOL_LABELS.read ?? uiText("ui.ChatBlocks.view")}</span>
          {/* 执行状态:转圈(执行中)/ ✓ 成功 / ✗ 报错——与主工具卡一致 */}
          {streaming && item.pending ? (
            <svg className="animate-spin text-accent" width="12" height="12" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.25" />
              <path d="M14 8a6 6 0 00-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          ) : !item.pending && fullAccessRequired ? (
            <span className="text-text-muted normal-case font-normal" style={{ fontSize: "var(--text-caption)" }}>{uiText("ui.ChatBlocks.fullAccessRequired")}</span>
          ) : !item.pending && item.result !== undefined && !contentErr ? (
            <svg className="shrink-0 state-ok" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
          ) : null}
        </span>
        {filePath ? (
          <button
            type="button"
            onClick={openFile}
            title={filePath}
            className="shrink-0 max-w-[260px] truncate font-mono text-[var(--color-link)] hover:underline transition-colors cursor-pointer"
            style={{ fontSize: "var(--text-detail)" }}
          >{baseName(filePath)}</button>
        ) : (
          <span className="text-text-muted font-mono" style={{ fontSize: "var(--text-detail)" }}>{uiText("ui.ChatBlocks.unknownFile")}</span>
        )}
        {item.durationMs !== undefined && <span className="text-text-muted tabular-nums" title={uiText("pi.toolDuration")} style={{ fontSize: "var(--text-caption)" }}>{(item.durationMs / 1000).toFixed(1)}s</span>}
      </div>
    );
  }

  return (
    // 融入气泡式(非独立卡片):无外框——标题行中性灰,展开区左竖线 + 深一档底(对齐思考块)
    <div className="mt-1.5 mb-1">
      {/* 标题行:点击区收窄到内容(w-fit,对齐思考块——不整行可点);文件名链接为独立按钮(点击开文件,不触发展开) */}
      <div className="relative flex max-w-full w-fit items-center gap-1.5 select-none group py-0.5">
        {/* Extend the toggle across metadata while keeping the file a separate keyboard target. */}
        <button
          type="button"
          onClick={fold.toggle}
          aria-expanded={hasExpandable ? showInput : undefined}
          className="shrink-0 flex items-center gap-1.5 min-w-0 cursor-pointer text-[var(--color-tool-title)] group-hover:text-text-primary transition-colors after:absolute after:inset-0"
        >
          <ToolIcon name={item.name} />
          <span className="whitespace-nowrap" style={{ fontSize: "var(--text-caption)" }}>{label}</span>
          {bashTitle && (
            <span className="truncate max-w-[200px] text-text-muted" style={{ fontSize: "var(--text-caption)" }}>· {bashTitle}</span>
          )}
          {/* MCP:标题行补具体名(server/tool)与意图——类别词"MCP"本身零信息量 */}
          {titleDetail && (
            <span className="truncate max-w-[180px] text-text-muted" style={{ fontSize: "var(--text-caption)" }}>· {titleDetail}</span>
          )}
          {toolIntent && (
            <span className="truncate max-w-[160px] text-text-muted" style={{ fontSize: "var(--text-caption)" }}>· {toolIntent}</span>
          )}
          {/* 执行中指示:tool_use 已到、result 未到且本行正在增长→ 转圈;回合结束的残留(中断无 result)不转 */}
          {streaming && item.pending && (
            <svg className="animate-spin text-accent" width="12" height="12" viewBox="0 0 16 16" fill="none">
              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="2" opacity="0.25" />
              <path d="M14 8a6 6 0 00-6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          )}
          {/* 执行完状态:成功 ✓ / 报错 ✗——与转圈互斥(pending=false 即完成,立即显示,不等回合结束) */}
          {!item.pending && visualError ? (
            <svg className="shrink-0 text-danger" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          ) : !item.pending && fullAccessRequired ? (
            <span className="text-text-muted normal-case font-normal" style={{ fontSize: "var(--text-caption)" }}>{uiText("ui.ChatBlocks.fullAccessRequired2")}</span>
          ) : !item.pending && item.result !== undefined && !contentErr ? (
            <svg className="shrink-0 state-ok" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5"/></svg>
          ) : null}
        </button>
        {/* 文件名链接:独立按钮,点击在 tab 打开文件;不触发展开 toggle */}
        {filePath && (
          <button
            type="button"
            onClick={openFile}
            title={filePath}
            className="relative min-w-0 max-w-[260px] truncate font-mono text-[var(--color-link)] hover:underline transition-colors cursor-pointer"
            style={{ fontSize: "var(--text-detail)" }}
          >{baseName(filePath)}</button>
        )}
        {/* 变更统计(+N -M)紧跟文件名后——编辑类有 diff;执行成败不展示状态文案。
            收进工具组的行同样显示:统计挂在展开区体内,组默认折叠,只有标题行可见 */}
        {item.result && diffStats_ && (diffStats_.added > 0 || diffStats_.removed > 0) && (
          <span className="shrink-0 normal-case tracking-normal text-text-muted" style={{ fontSize: "var(--text-caption)" }}>
            {diffStats_.added > 0 && <span className="text-success">+{diffStats_.added}</span>}
            {diffStats_.added > 0 && diffStats_.removed > 0 && " • "}
            {diffStats_.removed > 0 && <span className="text-danger">-{diffStats_.removed}</span>}
          </span>
        )}
        {item.durationMs !== undefined && <span className="text-text-muted tabular-nums" title={uiText("pi.toolDuration")} style={{ fontSize: "var(--text-caption)" }}>{(item.durationMs / 1000).toFixed(1)}s</span>}
        {/* 折叠箭头在文字右侧(对齐思考块):展开常显 ▼(旋转朝下),折叠态 hover 才出现 > */}
        <svg viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" className={`w-2.5 h-2.5 shrink-0 text-[var(--color-tool-title)] group-hover:text-text-primary motion-surface ${showInput ? "rotate-90 opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"}`}>
          <path d="M3.5 2l3 3-3 3"/>
        </svg>
      </div>
      {/* 展开动画:grid rows 0fr↔1fr 高度过渡;宽度不设 w-fit/grid-cols——块级自适应:
          气泡内其他内容(文本等)更宽则展开区铺满气泡,展开内容更宽则撑开气泡(max-w 75% 内)。
          折叠时 body 不渲染(bodyMounted)——隐藏内容不再撑开气泡宽度 */}
      {fold.bodyMounted && (
      <div inert={!showInput || !hasExpandable} className="md-fold">
        <div className="overflow-hidden min-w-0">
          {hasExpandable && (
            // 展开区:纯色块,底色比气泡深一档;内容随工具类型
            isDiffResult && !visualError ? (
              <div className="msg-process-detail mt-[2px] rounded-[var(--radius-lg)]" style={{ background: "var(--thinking-body)" }}>
                <div className="px-3 py-2"><DiffView text={item.result!} filePath={filePath} presentation={item.presentation} /></div>
              </div>
            ) : item.name === "bash" ? (
              <div className="msg-process-detail mt-[2px] rounded-[var(--radius-lg)]" style={{ background: "var(--thinking-body)" }}>
                {/* bash:命令在深色容器内,输出裸文本跟在下方;命令+输出整体一个滚动(封顶 6 行,对齐思考块) */}
                <div
                  className="px-2 py-2 overflow-y-auto overscroll-contain"
                  style={{ maxHeight: "calc(var(--text-detail) * 9.75 + 28px)" }}
                >
                  <div className="rounded-[var(--radius-lg)] bg-[var(--color-cmd-box)] px-2 py-1.5">
                    <pre className="text-text-secondary font-mono whitespace-pre-wrap break-all" style={{ fontSize: "var(--text-detail)" }}>{bashCmd ?? ""}</pre>
                  </div>
                  {bashOutput ? (
                    <pre className={`mt-1.5 ${visualError ? "text-danger" : "text-text-secondary"} font-mono whitespace-pre-wrap break-all leading-[1.625]`} style={{ fontSize: "var(--text-detail)" }}>{visualError ? toolResultText(bashOutput, item.presentation, true) : bashOutput}</pre>
                  ) : null}
                </div>
              </div>
            ) : item.result ? (
              // 有结果就铺结果——具体名(server/tool、技能名)已提到标题行,展开看结果更有信息量
              <div className="msg-process-detail mt-[2px] rounded-[var(--radius-lg)]" style={{ background: "var(--thinking-body)" }}>
                <div className="px-3 py-2">
                  <pre className={`${visualError ? "text-danger" : "text-text-secondary"} font-mono overflow-x-auto x-thin-scroll whitespace-pre-wrap min-h-[1.625em]`} style={{ fontSize: "var(--text-detail)" }}>
                    {truncateResult(toolResultText(item.result, item.presentation, !!item.resultError))}
                  </pre>
                </div>
              </div>
            ) : detailLabel ? (
              // 无结果时至少显示具体名,别让展开区空着
              <div className="msg-process-detail mt-[2px] rounded-[var(--radius-lg)]" style={{ background: "var(--thinking-body)" }}>
                <div className="px-3 py-2">
                  <span className="font-mono text-text-secondary" style={{ fontSize: "var(--text-detail)" }}>{detailLabel}</span>
                </div>
              </div>
            ) : null
            )}
        </div>
      </div>
      )}
      {item.nestedCalls && <div className="ml-3 mt-1 space-y-1 border-l border-border pl-2">
        {item.nestedCalls.calls.map(call => <details key={call.id} className="text-text-secondary text-[length:var(--text-detail)]">
          <summary className="cursor-pointer break-all">
            {intentFromInput(call.arguments) || call.name} · {call.status === "unfinished" ? (item.pending ? uiText("ui.ChatBlocks.running") : uiText("ui.ChatBlocks.incomplete")) : call.status === "error" ? uiText("ui.ChatBlocks.failed") : uiText("common.done")}
            {call.durationMs !== undefined && ` · ${call.durationMs}ms`}
          </summary>
          <pre className="whitespace-pre-wrap break-all font-mono">{call.arguments === undefined ? uiText("ui.ChatBlocks.argumentsNotRetained") : JSON.stringify(call.arguments, null, 2)}</pre>
          {call.error && <p className="text-danger whitespace-pre-wrap">{appText(call.error)}</p>}
        </details>)}
        {!item.pending && !item.nestedCalls.complete && <p className="text-text-muted text-[length:var(--text-caption)]">{uiText("ui.ChatBlocks.someNestedCallsOrArgumentsWereNot")}</p>}
      </div>}
    </div>
  );
}

// ── Exported render function ──────────────────────────

export function ChatBlockView({ block, streaming, isStreamingTail, initiallyExpanded }: { block: Block; streaming?: boolean; isStreamingTail?: boolean; initiallyExpanded?: boolean }): JSX.Element | null {
  switch (block.kind) {
    case "text": return <TextBlockView block={block} streaming={streaming} tail={isStreamingTail} />;
    case "thinking": return <ThinkingBlockView block={block} active={isStreamingTail} initiallyExpanded={initiallyExpanded} />;
    case "tool-group": return <ToolGroupView block={block} streaming={streaming} initiallyExpanded={initiallyExpanded} />;
    case "system": return null;
    case "tool-result-only": return <ToolResultOnlyView block={block} />;
  }
}

/** 工具结果独立显示(工具调用隐藏时):edit 显示 diff;write 显示内容预览(参照 cc);
 *  read/bash 路径/命令显示在标题行;其他显示结果 */
function ToolResultOnlyView({ block }: { block: ToolResultOnlyBlock }): JSX.Element | null {
  useUiLocale();
  const showFile = useProjectFile();
  // 工具调用本身被过滤时，共同底线拦截也保持安静；Agent 侧仍收到原始 error。
  if (isQuietSystemProtectionBlock(block.content, block.isError, block.presentation)) return null;
  if (isFullAccessRequiredBlock(block.content, block.isError, block.presentation)) {
    return <div className="mt-1.5 mb-1 text-text-muted" style={{ fontSize: "var(--text-caption)" }}>{uiText("ui.ChatBlocks.fullAccessRequired")}</div>;
  }
  const isDiff = !block.isError && (block.presentation ?? toolPresentation(block.content))?.kind === "edit_diff";
  // 标签:工具原名(与工具卡片一致);缺省"工具结果"
  const label = block.name || uiText("ui.ChatBlocks.toolResult");
  const stats = isDiff ? diffCount(block.content, block.presentation) : null;
  // 精简显示:read/write → 路径;bash → 命令(显示在标题行,不占内容区)
  const inp = block.input;
  // Pi 工具参数兼容 file_path 与 path 两种写法
  const filePath = typeof inp?.path === "string" ? inp.path : typeof inp?.file_path === "string" ? inp.file_path : undefined;
  const summary =
    (block.name === "read" || block.name === "write") && filePath ? filePath
    : block.name === "bash" && typeof inp?.command === "string" ? inp.command
    : undefined;
  // write:从工具调用参数取写入内容渲染带行号预览——新建/整体重写无旧内容可对比,显示内容而非 diff
  const writeContent = !block.isError && block.name === "write" && typeof inp?.content === "string" ? inp.content : undefined;
  const writeLines = writeContent ? writeContent.split("\n").length : 0;
  return (
    <div className={`mt-1.5 mb-1 rounded-[var(--radius-lg)] border overflow-hidden ${block.isError ? "border-danger-border" : "border-border"}`}>
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-surface-alt text-text-muted uppercase tracking-wider font-semibold border-b border-border" style={{ fontSize: "var(--text-caption)" }}>
        <span className="shrink-0">{label}</span>
        {block.imagePath && <button type="button" className="normal-case font-mono text-[var(--color-link)] hover:underline" title={block.imagePath} onClick={() => { showFile(block.imagePath!, baseName(block.imagePath!)); }}>{baseName(block.imagePath)}</button>}
        {block.durationMs !== undefined && <span className="normal-case font-normal tabular-nums" title={uiText("pi.toolDuration")}>{(block.durationMs / 1000).toFixed(1)}s</span>}
        {summary && (
          <span className="normal-case tracking-normal font-normal text-text-secondary font-mono truncate">{summary}</span>
        )}
        {writeLines > 0 && (
          <span className="normal-case tracking-normal font-normal shrink-0 text-text-secondary">{writeLines} {uiText("ui.ChatBlocks.lines")}</span>
        )}
        {stats && (stats.added > 0 || stats.removed > 0) && (
          <span className="normal-case tracking-normal font-normal shrink-0">
            {stats.added > 0 && <span className="text-success">+{stats.added}</span>}
            {stats.added > 0 && stats.removed > 0 && " • "}
            {stats.removed > 0 && <span className="text-danger">-{stats.removed}</span>}
          </span>
        )}
      </div>
      {isDiff && (
        <div className="bg-surface px-3 py-2">
          <DiffView text={block.content} filePath={block.filePath} presentation={block.presentation} />
        </div>
      )}
      {writeContent !== undefined && (
        <div className="bg-surface px-3 py-2 overflow-x-auto x-thin-scroll">
          <pre className="text-text-secondary font-mono leading-relaxed" style={{ fontSize: "var(--text-detail)" }}>{numberLines(writeContent)}</pre>
        </div>
      )}
      {!isDiff && (!summary || block.isError) && writeContent === undefined && (
        <div className="bg-surface px-3 py-2">
          <pre className={`text-text-secondary font-mono whitespace-pre-wrap ${block.isError ? "text-danger" : ""}`} style={{ fontSize: "var(--text-detail)" }}>{truncateResult(toolResultText(block.content, block.presentation, !!block.isError))}</pre>
        </div>
      )}
    </div>
  );
}
