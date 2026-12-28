/** 6 色通道板，避免与 UI 强调色（--gh-violet）混用，节点与所属分支线保持同色。 */
export const LANE_COLORS = [
  "var(--gh-teal)",
  "var(--gh-blue)",
  "var(--gh-amber)",
  "var(--gh-coral)",
  "var(--gh-cyan)",
  "var(--gh-olive)",
] as const;

export const laneColor = (index: number): string => LANE_COLORS[index % LANE_COLORS.length]!;

export type CommitRefChip = {
  label: string;
  kind: "head" | "tag" | "remote" | "local";
};

const REMOTE_PREFIX = /^(?:origin|upstream|remotes|github|gitlab)\//i;
const REF_SORT_ORDER: Record<CommitRefChip["kind"], number> = {
  head: 0,
  tag: 1,
  local: 2,
  remote: 3,
};

/** 将 Git %D 装饰输出拆分为分类标签，并按 HEAD > Tag > 本地分支 > 远端分支排序。 */
export function parseCommitRefs(raw: string): CommitRefChip[] {
  if (!raw) return [];
  const chips: CommitRefChip[] = [];
  for (const part of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (part.startsWith("HEAD -> ")) {
      chips.push({ label: part.slice(8).trim(), kind: "head" });
    } else if (part === "HEAD") {
      chips.push({ label: "HEAD", kind: "head" });
    } else if (part.startsWith("tag: ")) {
      chips.push({ label: part.slice(5).trim(), kind: "tag" });
    } else if (REMOTE_PREFIX.test(part)) {
      chips.push({ label: part, kind: "remote" });
    } else {
      chips.push({ label: part, kind: "local" });
    }
  }
  return chips.sort((a, b) => REF_SORT_ORDER[a.kind] - REF_SORT_ORDER[b.kind]);
}
