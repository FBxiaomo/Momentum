import type { CSSProperties } from "react";
import { uiText as t } from "../../lib/i18n";

const AVATAR_TONES = [
  "var(--gh-violet)",
  "var(--gh-teal)",
  "var(--gh-blue)",
  "var(--gh-amber)",
  "var(--gh-coral)",
  "var(--gh-cyan)",
] as const;

const CONV_TYPES = new Set([
  "feat",
  "fix",
  "refactor",
  "docs",
  "test",
  "chore",
  "perf",
  "style",
  "build",
  "ci",
  "release",
]);

export interface DiffLineRow {
  cls: string;
  oldNum: string;
  newNum: string;
  text: string;
}

/** 按作者名稳定映射柔色微头像样式与首字。 */
export function authorAvatarMeta(name: string): { initial: string; style: CSSProperties } {
  const clean = (name || "?").trim();
  let hash = 0;
  for (let i = 0; i < clean.length; i++) hash = ((hash << 5) - hash + clean.charCodeAt(i)) | 0;
  const tone = AVATAR_TONES[Math.abs(hash) % AVATAR_TONES.length]!;
  const initial = Array.from(clean)[0] ?? "?";
  return {
    initial,
    style: {
      "--gh-avatar-fg": tone,
      "--gh-avatar-bg": `color-mix(in srgb, ${tone} 16%, transparent)`,
    } as CSSProperties,
  };
}

/** 将近 7 天内的提交时间转为相对时间，超过 7 天回落短日期格式。 */
export function formatRelativeCommitTime(dateStr: string, fallback: Intl.DateTimeFormat): string {
  if (!dateStr) return "";
  const ts = new Date(dateStr).getTime();
  if (!Number.isFinite(ts)) return "";
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec >= -60 && diffSec < 60) return t("gitHistory.justNow");
  if (diffSec >= 60 && diffSec < 3600) return t("gitHistory.minutesAgo", { n: Math.floor(diffSec / 60) });
  if (diffSec >= 3600 && diffSec < 86400) return t("gitHistory.hoursAgo", { n: Math.floor(diffSec / 3600) });
  if (diffSec >= 86400 && diffSec < 86400 * 7) return t("gitHistory.daysAgo", { n: Math.floor(diffSec / 86400) });
  return fallback.format(new Date(ts));
}

/** 识别 Conventional Commits 类型前缀（如 feat(ui): ...）。 */
export function parseConvCommit(subject: string): { type: string; scope: string } | null {
  const match = /^([a-z]{2,10})(?:\(([^)]+)\))?(!)?:\s*/i.exec(subject || "");
  if (!match) return null;
  const type = match[1]!.toLowerCase();
  if (!CONV_TYPES.has(type)) return null;
  return { type, scope: match[2] ?? "" };
}

/** 拆分目录与文件名，便于弱化路径、突出文件名。 */
export function splitFilePath(filePath: string): { dir: string; name: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx < 0) return { dir: "", name: filePath };
  return { dir: filePath.slice(0, idx + 1), name: filePath.slice(idx + 1) };
}

/** 计算 5 格 DiffStat 比例微条的新增/删除/空格数。 */
export function computeDiffBarSlots(added: number | null, removed: number | null): { add: number; del: number; empty: number } | null {
  if (added === null || removed === null) return null;
  const total = added + removed;
  const slots = 5;
  let add = 0;
  let del = 0;
  if (total > 0) {
    add = Math.round((added / total) * slots);
    del = Math.round((removed / total) * slots);
    if (added > 0 && add === 0) {
      add = 1;
      del = Math.min(del, slots - 1);
    }
    if (removed > 0 && del === 0) {
      del = 1;
      add = Math.min(add, slots - 1);
    }
    while (add + del > slots) {
      if (add >= del) add--;
      else del--;
    }
  }
  return { add, del, empty: Math.max(0, slots - add - del) };
}

/** 解析 unified diff，生成带旧/新双列行号的行数组，并按开关过滤元信息头。 */
export function parseUnifiedDiffLines(patch: string, showMeta: boolean): DiffLineRow[] {
  const rawLines = patch.split(/\r?\n/);
  const out: DiffLineRow[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const line of rawLines) {
    const isMeta =
      line.startsWith("diff ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ") ||
      line.startsWith("new file mode") ||
      line.startsWith("deleted file mode") ||
      line.startsWith("similarity index") ||
      line.startsWith("rename ");
    if (isMeta) {
      if (showMeta) out.push({ cls: "gh-dl-meta", oldNum: "", newNum: "", text: line });
      continue;
    }
    if (line.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldLine = Number.parseInt(m[1]!, 10);
        newLine = Number.parseInt(m[2]!, 10);
      }
      out.push({ cls: "gh-dl-hunk", oldNum: "⋯", newNum: "⋯", text: line });
      continue;
    }
    if (line.startsWith("+")) {
      out.push({ cls: "gh-dl-add", oldNum: "", newNum: newLine ? String(newLine++) : "", text: line });
    } else if (line.startsWith("-")) {
      out.push({ cls: "gh-dl-del", oldNum: oldLine ? String(oldLine++) : "", newNum: "", text: line });
    } else {
      out.push({
        cls: "",
        oldNum: oldLine ? String(oldLine++) : "",
        newNum: newLine ? String(newLine++) : "",
        text: line || " ",
      });
    }
  }
  return out;
}
