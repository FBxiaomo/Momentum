import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SEASONAL_MOMENTS,
  normalizeSeasonalMoments,
  type SeasonalMomentsSettings,
} from "@shared/seasonal-moments";
import zh from "@shared/i18n/locales/zh-CN.json";
import en from "@shared/i18n/locales/en.json";
import { SEASONAL_CATALOG, SEASONAL_IDS } from "./catalog";
import { dayOfYearDate, easterSunday, usThanksgiving, caThanksgiving } from "./calendar/holidays";
import { LUNAR_YEAR_TABLE } from "./calendar/lunar-table";
import { getSolarTermDate } from "./calendar/solar-terms";
import { computeSeason, msUntilNextLocalMidnight, resolveActiveScene } from "./calendar/resolver";
import { SeasonalSceneLayer, computeVisualBudget } from "./scenes/SeasonalSceneLayer";
import { SeasonalThumb } from "./scenes/SeasonalThumb";

function makeSettings(overrides: Partial<SeasonalMomentsSettings> = {}): SeasonalMomentsSettings {
  return {
    ...DEFAULT_SEASONAL_MOMENTS,
    enabled: true,
    categories: { ...DEFAULT_SEASONAL_MOMENTS.categories, ...overrides.categories },
    ...overrides,
  };
}

function localDate(y: number, m: number, d: number, h = 12, min = 0): Date {
  return new Date(y, m - 1, d, h, min, 0);
}

describe("岁时彩蛋场景目录与渲染完整性", () => {
  it("所有场景 ID 唯一、共 80 项，且双语词条齐全", () => {
    expect(SEASONAL_CATALOG.length).toBe(80);
    expect(SEASONAL_IDS.size).toBe(SEASONAL_CATALOG.length);
    for (const item of SEASONAL_CATALOG) {
      expect(item.sampleDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect((zh as Record<string, string>)[`seasonal.scene.${item.id}.name`]).toBeTruthy();
      expect((zh as Record<string, string>)[`seasonal.scene.${item.id}.desc`]).toBeTruthy();
      expect((en as Record<string, string>)[`seasonal.scene.${item.id}.name`]).toBeTruthy();
      expect((en as Record<string, string>)[`seasonal.scene.${item.id}.desc`]).toBeTruthy();
    }
  });

  it("Momentum 周年缺少可靠日期时仅允许手动预览", () => {
    const item = SEASONAL_CATALOG.find((s) => s.id === "fun-momentum-anniversary");
    expect(item?.autoEnabled).toBe(false);
    expect(item?.manualOnlyReasonKey).toBeTruthy();
    const res = resolveActiveScene({ now: localDate(2026, 7, 23), settings: makeSettings() });
    expect(res.scene.id).not.toBe("fun-momentum-anniversary");
  });

  it("全部 80 个场景均能静态渲染出原创 SVG 物件和缩略图", () => {
    for (const scene of SEASONAL_CATALOG) {
      const html = renderToStaticMarkup(
        createElement(SeasonalSceneLayer, {
          scene,
          richness: "rich",
          stageWidth: 232,
          reduced: true,
          paused: false,
        }),
      );
      expect(html, `scene ${scene.id}`).toContain("<svg");
      expect(html, `scene ${scene.id}`).toContain('aria-hidden="true"');

      const thumb = renderToStaticMarkup(createElement(SeasonalThumb, { scene }));
      expect(thumb, `thumb ${scene.id}`).toContain("<svg");
    }
  });

  it("丰富度与窄窗退化符合遮挡上限", () => {
    expect(computeVisualBudget("minimal", 220, false, false)).toMatchObject({
      showLeft: true, showRight: false, showExtra: false, showGround: false, particles: 0,
    });
    expect(computeVisualBudget("standard", 220, false, false).particles).toBeLessThanOrEqual(6);
    expect(computeVisualBudget("rich", 240, false, false).particles).toBeLessThanOrEqual(8);
    expect(computeVisualBudget("rich", 140, true, false)).toMatchObject({
      showRight: false, showExtra: false,
    });
    expect(computeVisualBudget("standard", 60, true, false)).toMatchObject({
      showLeft: false, showRight: false, showGround: false, particles: 0,
    });
  });
});

describe("岁时彩蛋日期解析器", () => {
  it("准确处理有三十与无三十（廿九）的除夕", () => {
    expect(LUNAR_YEAR_TABLE[2024]?.eve).toBe("2024-02-09");
    expect(LUNAR_YEAR_TABLE[2025]?.eve).toBe("2025-01-28");
    expect(LUNAR_YEAR_TABLE[2026]?.eve).toBe("2026-02-16");
    expect(LUNAR_YEAR_TABLE[2027]?.eve).toBe("2027-02-06");
    expect(resolveActiveScene({ now: localDate(2026, 2, 16), settings: makeSettings() }).scene.id).toBe("cn-new-years-eve");
  });

  it("春节分日正确切换（初一、初二至初五、初六至十四、元宵）", () => {
    expect(resolveActiveScene({ now: localDate(2026, 2, 17), settings: makeSettings() }).scene.id).toBe("cn-spring-day1");
    const day3 = resolveActiveScene({ now: localDate(2026, 2, 19), settings: makeSettings() });
    expect(day3.scene.id).toBe("cn-spring-day2-5");
    expect(day3.variantDay).toBe(3);
    expect(resolveActiveScene({ now: localDate(2026, 2, 24), settings: makeSettings() }).scene.id).toBe("cn-spring-day6-14");
    expect(resolveActiveScene({ now: localDate(2026, 3, 3), settings: makeSettings() }).scene.id).toBe("cn-lantern");
  });

  it("二十四节气计算准确并覆盖随后 2 天窗口", () => {
    expect(getSolarTermDate(2026, "term-lichun")).toBe("2026-02-04");
    expect(getSolarTermDate(2026, "term-qingming")).toBe("2026-04-05");
    expect(getSolarTermDate(2026, "term-xiazhi")).toBe("2026-06-21");
    expect(getSolarTermDate(2026, "term-qiufen")).toBe("2026-09-23");
    expect(getSolarTermDate(2026, "term-dongzhi")).toBe("2026-12-22");
    expect(resolveActiveScene({ now: localDate(2026, 11, 22), settings: makeSettings() }).scene.id).toBe("term-xiaoxue");
    expect(resolveActiveScene({ now: localDate(2026, 11, 24), settings: makeSettings() }).scene.id).toBe("term-xiaoxue");
  });

  it("清明与冬至跨类复用且去重，任一来源开启即可出现", () => {
    const onlyTerm = makeSettings({
      categories: { "solar-term": true, "cn-festival": false, "intl-festival": false, "fun-anniversary": false },
    });
    const onlyCn = makeSettings({
      categories: { "solar-term": false, "cn-festival": true, "intl-festival": false, "fun-anniversary": false },
    });
    const neither = makeSettings({
      categories: { "solar-term": false, "cn-festival": false, "intl-festival": false, "fun-anniversary": false },
    });
    expect(resolveActiveScene({ now: localDate(2026, 12, 22), settings: onlyTerm }).scene.id).toBe("term-dongzhi");
    expect(resolveActiveScene({ now: localDate(2026, 12, 22), settings: onlyCn }).scene.id).toBe("term-dongzhi");
    expect(resolveActiveScene({ now: localDate(2026, 12, 22), settings: neither }).scene.id).toBe("season-winter");
  });

  it("平安夜覆盖圣诞窗口，跨年夜与元旦无缝衔接", () => {
    expect(resolveActiveScene({ now: localDate(2026, 12, 23), settings: makeSettings() }).scene.id).toBe("intl-christmas");
    expect(resolveActiveScene({ now: localDate(2026, 12, 24), settings: makeSettings() }).scene.id).toBe("intl-christmas-eve");
    expect(resolveActiveScene({ now: localDate(2026, 12, 25), settings: makeSettings() }).scene.id).toBe("intl-christmas");
    const nye = resolveActiveScene({ now: localDate(2026, 12, 31, 23, 59), settings: makeSettings() });
    expect(nye.scene.id).toBe("intl-new-years-eve");
    expect(nye.isNewYearTransition).toBe(true);
    expect(resolveActiveScene({ now: localDate(2027, 1, 1), settings: makeSettings() }).scene.id).toBe("new-years-day");
  });

  it("区分美国与加拿大感恩节、复活节与闰年程序员日", () => {
    expect(usThanksgiving(2026)).toBe("2026-11-26");
    expect(caThanksgiving(2026)).toBe("2026-10-12");
    expect(easterSunday(2026)).toBe("2026-04-05");
    expect(dayOfYearDate(2026, 256)).toBe("2026-09-13");
    expect(dayOfYearDate(2024, 256)).toBe("2024-09-12");
    expect(resolveActiveScene({ now: localDate(2026, 10, 12), region: "CA", settings: makeSettings() }).scene.id).toBe("intl-thanksgiving-ca");
    expect(resolveActiveScene({ now: localDate(2026, 11, 26), region: "US", settings: makeSettings() }).scene.id).toBe("intl-thanksgiving-us");
  });

  it("南半球对调气象季节；超出支持年份回退四季", () => {
    expect(computeSeason(1, "CN")).toBe("winter");
    expect(computeSeason(1, "AU")).toBe("summer");
    expect(computeSeason(7, "AU")).toBe("winter");
    expect(resolveActiveScene({ now: localDate(2099, 7, 15), settings: makeSettings() }).scene.id).toBe("season-summer");
  });

  it("伙伴相遇纪念日仅在真实启用满一年后触发，且不追溯编造", () => {
    const firstYear = makeSettings({ firstEnabledDate: "2026-04-12" });
    expect(resolveActiveScene({ now: localDate(2026, 4, 12), settings: firstYear }).scene.id).not.toBe("fun-companion-anniversary");
    expect(resolveActiveScene({ now: localDate(2027, 4, 12), settings: firstYear }).scene.id).toBe("fun-companion-anniversary");
  });

  it("损坏或未知 pinnedSceneId 安全回退 auto 模式", () => {
    const normalized = normalizeSeasonalMoments(
      { enabled: true, mode: "pinned", pinnedSceneId: "unknown-scene", richness: "bad" },
      SEASONAL_IDS,
    );
    expect(normalized.mode).toBe("auto");
    expect(normalized.pinnedSceneId).toBeNull();
    expect(normalized.richness).toBe("standard");
  });

  it("准确计算距下一本地午夜的唤醒间隔", () => {
    const ms = msUntilNextLocalMidnight(localDate(2026, 6, 1, 23, 50));
    expect(ms).toBeGreaterThan(9 * 60_000);
    expect(ms).toBeLessThan(11 * 60_000);
  });
});
