import { deliveryDocument } from "@shared/project-deliveries";
import { hasVisibleText } from "@shared/empty-reply";
import { marked } from "marked";
import { chatLinkDefinitions, chatMarkdownLexer } from "../lib/chat-markdown-lexer";
import { markdownFileLink } from "../lib/markdown-file-link";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";

export interface DeliveryRow {
  paths: string[];
  receipt?: "noSummary" | "toolFailed" | "noResult" | "emptyReply";
}

const cue = /交付文件|文件[：:]|已(?:生成|导出|保存|写入|创建|复制|放到|放在)|文件(?:在|路径|位置|已)|下载|附件|deliver(?:ed|able)|generated|exported|saved|created|download|\bfile\s*:/i;
const negative = /未(?:能|生成|找到|创建)|失败|不存在|删除|如果|可以(?:生成|创建)|例如|not (?:found|created)|failed/i;
const parsed = new WeakMap<StreamEntry, string[]>();

function answerPaths(text: string): string[] {
  if (!text.includes(".")) return [];
  const paths = new Set<string>();
  const source = text.slice(0, 65536);
  const references = chatLinkDefinitions(source);
  const lexer = references || source.includes("](") ? chatMarkdownLexer(references) : undefined;
  let fence = "";
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*]\s+/, "");
    const marker = /^(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      continue;
    }
    if (fence || !line || paths.size >= 8) continue;
    const add = (path: string) => {
      if (paths.size < 8 && path.length <= 4096 && deliveryDocument.test(path)) paths.add(path);
    };
    const prefix = line.split(/[\x60[]/, 1)[0]!;
    if (negative.test(prefix) && !/^交付文件\s*[:：]/.test(prefix)) continue;
    const hasLinks = line.includes("](") || (references && line.includes("["));
    if (lexer && hasLinks) {
      const explicit = cue.test(line);
      marked.walkTokens(lexer.inlineTokens(line), token => {
        if (token.type !== "link" && token.type !== "image") return;
        if (!explicit && !deliveryDocument.test(token.text)) return;
        const file = markdownFileLink(token.href);
        if (file) add(file.path);
      });
    }
    if (line.includes("\x60")) {
      if (cue.test(prefix) || /^\x60[^\x60]+\x60[。.!！]?$/.test(line)) {
        for (const match of line.matchAll(/\x60([^\x60\n]+)\x60/g)) add(match[1]!);
      }
    } else if (!hasLinks) {
      if (/^file:/i.test(line) && !/^file:\s+/i.test(line)) continue;
      const plain = line.replace(/^.*?(?:交付文件|已(?:生成|保存|导出|复制)|文件(?:路径|位置|在)?|generated|saved|file|download)(?:至|到)?\s*[：:]\s*/i, "")
        .replace(/^(?:已生成|已保存至|文件在)\s*/, "").replace(/[。.!！]$/, "")
        .replace(/\s*[（(]\s*\d[\d.]*\s*(?:[KMGT]?B|字节|bytes)\b.*$/i, "");
      add(plain);
    }
  }
  return [...paths];
}

// Match literal copy destinations only. Never interpret variables, pipes or executable shell fragments.
function toolPath(entry: Extract<StreamEntry, { kind: "tool_use" }>): string | undefined {
  const args = entry.input as Record<string, unknown> | undefined;
  if (!args) return;
  if (/^(write|edit)$/i.test(entry.name)) {
    const path = args.path ?? args.file_path;
    if (typeof path === "string") return path;
  }
  if (!/^(bash|powershell)$/i.test(entry.name) || typeof args.command !== "string") return;
  const copy = /(?:^|&&|[;\n])\s*(?:cp|copy-item|copy)\s+(?:-(?:force|f)\s+)?(?:-(?:literal)?path\s+)?(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s+(?:-destination\s+)?(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/i.exec(args.command);
  return copy?.[1] ?? copy?.[2] ?? copy?.[3];
}

function deliveryRow(messages: readonly ChatMessage[], indices: number[], finals: StreamEntry[], request = ""): DeliveryRow | undefined {
  const visible = finals.some(e => e.kind === "text" && hasVisibleText(e.text));
  const explicit = finals.flatMap(entry => {
    if (entry.kind !== "text") return [];
    if (!parsed.has(entry)) parsed.set(entry, answerPaths(entry.text));
    return parsed.get(entry)!;
  }).slice(0, 8);
  if (explicit.length) return { paths: explicit };
  const wantsFile = /文件|文档|报告|导出|交付|附件|\b(?:file|document|report|export)\b/i.test(request);
  if (visible && (!wantsFile || finals.some(e => e.kind === "text" && negative.test(e.text)))) return;

  const paths = new Set<string>();
  let result = false, failed = false, called = false;
  for (const index of indices) {
    const entries = messages[index]!.entries ?? [];
    const success = new Map<string, string>();
    for (const entry of entries) {
      if (entry.kind !== "tool_result") continue;
      result = true;
      if (entry.isError) failed = true;
      else success.set(entry.toolUseId, entry.content);
    }
    for (const entry of entries) {
      if (entry.kind !== "tool_use") continue;
      called = true;
      if (!entry.id || !success.has(entry.id)) continue;
      const path = toolPath(entry);
      if (path && deliveryDocument.test(path) && paths.size < 8) paths.add(path);
      // Only consume an explicit delivery line from successful shell output. Never scan arbitrary logs.
      else if (wantsFile && /^(bash|powershell)$/i.test(entry.name)) {
        const output = success.get(entry.id)!.slice(0, 8192);
        for (const line of output.split(/\r?\n/)) {
          if (!/^交付文件\s*[:：]/.test(line)) continue;
          for (const file of answerPaths(line)) if (paths.size < 8) paths.add(file);
        }
      }
    }
  }
  if (visible && !paths.size || !visible && !called && !result) return;
  return { paths: [...paths], receipt: visible ? undefined : failed ? "toolFailed" : result ? "noSummary" : "noResult" };
}

/** Supplemental rows do not change process folding, model history or tool visibility. */
export function collectDeliveries(
  rows: Map<number, DeliveryRow>, messages: readonly ChatMessage[], indices: number[], request: string | undefined,
  finals: Map<number, StreamEntry[]>, unsettled: boolean,
) {
  const lastAi = indices.at(-1)!;
  const last = messages[lastAi]!;
  if (indices.some(i => messages[i]!.agentRole || messages[i]!.forwarded || messages[i]!.outOfContext)) return;
  // Steering can insert a real user question between the copy result and the next assistant
  // in a single SDK run. Keep the file at its original position, including after reload.
  let start = 0;
  for (let n = 0; n < indices.length; n++) {
    const index = indices[n]!;
    const next = messages[index + 1];
    const step = messages[index]!;
    if (next?.role !== "user" || next.customType || step.stopReason !== "toolUse" || step.turnOutcome) continue;
    const prior = deliveryRow(messages, indices.slice(start, n + 1), [], request);
    if (prior?.paths.length) rows.set(index, prior);
    start = n + 1;
    request = next.text;
  }
  // Preserve successful file cards, but an internal request never needs a user-facing fallback receipt.
  if (!unsettled && last.emptyReply && last.turnOutcome === "failed") {
    const receipt = deliveryRow(messages, indices.slice(start), [], request);
    rows.set(lastAi, { paths: receipt?.paths ?? [], receipt: "emptyReply" });
    return;
  }
  const resumed = indices.slice(start).some(i => messages[i]!.continuationOfTurnId || messages[i]!.silentContinuation);
  if (last.silentContinuation && start < indices.length) {
    const receipt = deliveryRow(messages, indices.slice(start), [], request);
    if (receipt?.paths.length) rows.set(lastAi, { paths: receipt.paths });
    return;
  }
  if (unsettled || start >= indices.length || last.turnOutcome === "failed" ||
    last.stopReason === "error" || last.stopReason === "aborted") return;
  if (last.turnOutcome !== "completed" && (last.streaming || last.stopReason !== "stop")) return;
  const anchor = [...finals.keys()].at(-1) ?? lastAi;
  const delivery = deliveryRow(messages, indices.slice(start), finals.get(anchor) ?? [], request);
  if (resumed && delivery?.receipt) {
    if (delivery.paths.length) rows.set(anchor, { paths: delivery.paths });
  } else if (delivery) rows.set(anchor, delivery);
}
