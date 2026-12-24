import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SEASONAL_MOMENTS, type SeasonalMomentsSettings } from "@shared/seasonal-moments";

describe("settings-store 岁时彩蛋持久化与竞态保护", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("滞后的 loadFromElectron 旧快照不会覆盖用户刚开启的开关与丰富度", async () => {
    let resolveGet!: (value: Record<string, unknown>) => void;
    const saved: SeasonalMomentsSettings[] = [];
    vi.stubGlobal("window", {
      electronAPI: {
        settings: {
          get: () => new Promise<Record<string, unknown>>((resolve) => { resolveGet = resolve; }),
          set: vi.fn(async (_key: string, value: SeasonalMomentsSettings) => {
            saved.push(value);
          }),
        },
      },
    });
    vi.stubGlobal("document", {
      documentElement: { style: { setProperty: vi.fn() }, dataset: {} },
    });

    const { useSettingsStore } = await import("../../../stores/settings-store");
    const loading = useSettingsStore.getState().loadFromElectron();

    await useSettingsStore.getState().updateLabsSeasonalMoments((cur) => ({
      ...cur,
      enabled: true,
      richness: "rich",
    }));

    // 模拟更早发起的 settings:get 此时才返回旧的默认关闭快照
    resolveGet({ labsSeasonalMoments: { ...DEFAULT_SEASONAL_MOMENTS } });
    await loading;

    const current = useSettingsStore.getState().labsSeasonalMoments;
    expect(current.enabled).toBe(true);
    expect(current.richness).toBe("rich");
    expect(saved[0]?.enabled).toBe(true);
    expect(saved[0]?.richness).toBe("rich");

    vi.unstubAllGlobals();
  });
});
