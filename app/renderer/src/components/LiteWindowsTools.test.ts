// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LiteWindowsTools } from "./LiteWindowsTools";

vi.mock("@shared/edition", () => ({ IS_LITE: true }));
vi.mock("../lib/i18n", () => ({
  uiText: (key: string) => key, appText: String, uiI18n: { language: "en" }, useUiLocale: vi.fn(),
}));

const ready = { systemRuntime: true, installed: false, busy: false, freeBytes: 123 };
const status = vi.fn(async () => ready);
const install = vi.fn(async () => ({ ...ready, installed: true, installedBytes: 123 }));
const retest = vi.fn(async () => {});
const container = document.createElement("div");
let root: ReturnType<typeof createRoot>;
async function mount(terminal = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(window, { electronAPI: { liteComponents: { status, install }, env: { retest }, platform: "win32" } });
  root = createRoot(container);
  await act(async () => root.render(createElement(LiteWindowsTools, { terminal })));
}
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("keeps the terminal clear when system Git works", async () => {
  await mount(true);
  expect(status).toHaveBeenCalledOnce();
  expect(container.textContent).toBe("");
});

it("retries status without downloading and refreshes environment after an explicit install", async () => {
  status.mockRejectedValueOnce(new Error("offline"));
  await mount();
  const button = () => container.querySelector("button")!;
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
  expect(install).not.toHaveBeenCalled();
  expect(button().textContent).toBe("liteComponents.optional");
  await act(async () => button().click());
  expect(install).toHaveBeenCalledOnce();
  expect(retest).toHaveBeenCalledOnce();
});
