import { describe, expect, it } from "vitest";
import { shouldCompact } from "@earendil-works/pi-coding-agent";
import {
  autoCompactionTriggerTokens,
  applyAutoCompactionPolicy,
  MAX_AUTO_COMPACTION_KEEP_RECENT_TOKENS,
  MIN_AUTO_COMPACTION_RESERVE_TOKENS,
} from "./compaction-policy";

const base = { enabled: false, reserveTokens: 4096, keepRecentTokens: 20000 };

describe("fixed auto-compaction policy", () => {
  it("triggers at 80% of large windows", () => {
    for (const [window, trigger] of [[1_000_000, 800_000], [200_000, 160_000], [128_000, 102_400]] as const) {
      expect(autoCompactionTriggerTokens(window)).toBe(trigger);
      const policy = applyAutoCompactionPolicy(base, window);
      expect(policy).toMatchObject({ enabled: true, reserveTokens: window - trigger, keepRecentTokens: MAX_AUTO_COMPACTION_KEEP_RECENT_TOKENS });
      expect(shouldCompact(trigger, window, policy)).toBe(false);
      expect(shouldCompact(trigger + 1, window, policy)).toBe(true);
    }
  });

  it("keeps the 16K safety reserve on small windows and clamps the kept tail proportionally", () => {
    expect(autoCompactionTriggerTokens(32_000)).toBe(32_000 - MIN_AUTO_COMPACTION_RESERVE_TOKENS);
    expect(applyAutoCompactionPolicy(base, 32_000)).toMatchObject({
      enabled: true, reserveTokens: MIN_AUTO_COMPACTION_RESERVE_TOKENS, keepRecentTokens: 5205,
    });
    expect(applyAutoCompactionPolicy(base, 8_000)).toMatchObject({ enabled: true, reserveTokens: 7_999, keepRecentTokens: 1 });
  });

  it("never lets imported settings turn auto-compaction off or shrink the reserve", () => {
    const settings = { enabled: false, reserveTokens: 50_000, keepRecentTokens: 12_000 };
    expect(applyAutoCompactionPolicy(settings, 200_000)).toMatchObject({
      enabled: true, reserveTokens: 50_000, keepRecentTokens: 12_000,
    });
    expect(applyAutoCompactionPolicy({ ...base, keepRecentTokens: 60_000 }, 200_000).keepRecentTokens)
      .toBe(MAX_AUTO_COMPACTION_KEEP_RECENT_TOKENS);
  });

  it("leaves unknown windows on Pi defaults while still forcing auto-compaction on", () => {
    expect(applyAutoCompactionPolicy(base, undefined)).toEqual({ ...base, enabled: true });
    expect(applyAutoCompactionPolicy(base, 0)).toEqual({ ...base, enabled: true });
  });
});
