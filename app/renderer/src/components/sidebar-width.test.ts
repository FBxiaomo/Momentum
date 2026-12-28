import { describe, expect, it } from "vitest";
import {
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAIN_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
  clampSidebarWidth,
  readSidebarWidth,
  writeSidebarWidth,
} from "./sidebar-width";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe("sidebar-width", () => {
  it("将宽度限制在最小与最大范围之间", () => {
    expect(clampSidebarWidth(120, 1440)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampSidebarWidth(600, 1440)).toBe(SIDEBAR_MAX_WIDTH);
    expect(clampSidebarWidth(312.6, 1440)).toBe(313);
  });

  it("在较窄窗口下为主工作区预留最小宽度", () => {
    const viewportWidth = 700;
    expect(clampSidebarWidth(400, viewportWidth)).toBe(viewportWidth - SIDEBAR_MAIN_MIN_WIDTH);
    // 窗口极窄时仍不低于侧边栏最小宽度
    expect(clampSidebarWidth(400, 500)).toBe(SIDEBAR_MIN_WIDTH);
  });

  it("遇到非法数值时回退到默认宽度", () => {
    expect(clampSidebarWidth(Number.NaN, 1280)).toBe(SIDEBAR_DEFAULT_WIDTH);
    expect(clampSidebarWidth(Number.POSITIVE_INFINITY, 1280)).toBe(SIDEBAR_DEFAULT_WIDTH);
  });

  it("正确读取与写入持久化宽度", () => {
    const storage = createMemoryStorage();
    expect(readSidebarWidth(storage)).toBeUndefined();

    writeSidebarWidth(320, storage);
    expect(storage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBe("320");
    expect(readSidebarWidth(storage)).toBe(320);

    writeSidebarWidth(undefined, storage);
    expect(storage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)).toBeNull();
    expect(readSidebarWidth(storage)).toBeUndefined();
  });

  it("忽略超出合法范围或损坏的本地存储值", () => {
    expect(readSidebarWidth(createMemoryStorage({ [SIDEBAR_WIDTH_STORAGE_KEY]: "100" }))).toBeUndefined();
    expect(readSidebarWidth(createMemoryStorage({ [SIDEBAR_WIDTH_STORAGE_KEY]: "900" }))).toBeUndefined();
    expect(readSidebarWidth(createMemoryStorage({ [SIDEBAR_WIDTH_STORAGE_KEY]: "abc" }))).toBeUndefined();
    expect(readSidebarWidth(createMemoryStorage({ [SIDEBAR_WIDTH_STORAGE_KEY]: "240.5" }))).toBeUndefined();
  });
});
