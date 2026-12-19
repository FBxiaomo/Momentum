import { describe, expect, it } from "vitest";
import {
  buildPerformanceProfileForMode,
  detectPerformanceTier,
  readPerformanceMode,
  resolvePerformanceProfile,
} from "./performance-profile";

const GiB = 1024 ** 3;

describe("performance-profile", () => {
  it("非法模式回退到 auto", () => {
    expect(readPerformanceMode(undefined)).toBe("auto");
    expect(readPerformanceMode("turbo")).toBe("auto");
    expect(readPerformanceMode(123)).toBe("auto");
    expect(readPerformanceMode("lite")).toBe("lite");
    expect(readPerformanceMode("balanced")).toBe("balanced");
    expect(readPerformanceMode("full")).toBe("full");
  });

  it("按物理内存容差阈值自动分档", () => {
    // 核显占用后的典型 2G 机器读数
    expect(detectPerformanceTier(1.85 * GiB)).toBe("lite");
    expect(detectPerformanceTier(2 * GiB)).toBe("lite");
    expect(detectPerformanceTier(3 * GiB)).toBe("lite");
    // 4G / 6G 范围
    expect(detectPerformanceTier(3.5 * GiB)).toBe("balanced");
    expect(detectPerformanceTier(4 * GiB)).toBe("balanced");
    expect(detectPerformanceTier(6 * GiB)).toBe("balanced");
    // 8G+ 范围
    expect(detectPerformanceTier(8 * GiB)).toBe("full");
    expect(detectPerformanceTier(16 * GiB)).toBe("full");
  });

  it("支持手动覆盖档位并保留总内存信息", () => {
    const liteOn16g = resolvePerformanceProfile("lite", 16 * GiB);
    expect(liteOn16g.mode).toBe("lite");
    expect(liteOn16g.tier).toBe("lite");
    expect(liteOn16g.totalMemoryMiB).toBe(16384);
    expect(liteOn16g.prewarmSdk).toBe(false);
    expect(liteOn16g.maxMountedEditors).toBe(1);
    expect(liteOn16g.v8MaxOldSpaceMiB).toBe(256);

    const fullOn2g = resolvePerformanceProfile("full", 2 * GiB);
    expect(fullOn2g.mode).toBe("full");
    expect(fullOn2g.tier).toBe("full");
    expect(fullOn2g.totalMemoryMiB).toBe(2048);
    expect(fullOn2g.prewarmSdk).toBe(true);
    expect(fullOn2g.maxMountedEditors).toBe(Number.POSITIVE_INFINITY);
    expect(fullOn2g.v8MaxOldSpaceMiB).toBeNull();
  });

  it("buildPerformanceProfileForMode 与 resolvePerformanceProfile 保持一致", () => {
    const a = resolvePerformanceProfile("auto", 4 * GiB);
    const b = buildPerformanceProfileForMode("auto", 4096);
    expect(b).toEqual(a);
  });
});
