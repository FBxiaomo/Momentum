import { expect, it } from "vitest";
import { laneColor, LANE_COLORS, parseCommitRefs } from "./history-refs";

it("parses and sorts HEAD, tags, local and remote refs into typed chips", () => {
  const chips = parseCommitRefs("origin/main, feature/nav, tag: v1.2.0, HEAD -> main");
  expect(chips).toEqual([
    { label: "main", kind: "head" },
    { label: "v1.2.0", kind: "tag" },
    { label: "feature/nav", kind: "local" },
    { label: "origin/main", kind: "remote" },
  ]);
});

it("handles detached HEAD and empty strings cleanly", () => {
  expect(parseCommitRefs("")).toEqual([]);
  expect(parseCommitRefs("HEAD, tag: rc-1")).toEqual([
    { label: "HEAD", kind: "head" },
    { label: "rc-1", kind: "tag" },
  ]);
});

it("cycles across six distinct lane colors without reusing accent violet", () => {
  const palette = Array.from({ length: LANE_COLORS.length }, (_, i) => laneColor(i));
  expect(new Set(palette).size).toBe(6);
  expect(palette).not.toContain("var(--gh-violet)");
  expect(laneColor(LANE_COLORS.length)).toBe(laneColor(0));
});
