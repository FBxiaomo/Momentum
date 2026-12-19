// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useSettingsStore } from "../stores/settings-store";
import { EditorPanel } from "./EditorPanel";

const api = vi.hoisted(() => {
  function language(noSemanticValidation: boolean) {
    let options = { noSemanticValidation, noSyntaxValidation: false, onlyVisible: true };
    return {
      getDiagnosticsOptions: () => options,
      setDiagnosticsOptions: vi.fn((next: typeof options) => { options = next; }),
    };
  }
  return {
    editor: { defineTheme: vi.fn(), setTheme: vi.fn() },
    languages: { setMonarchTokensProvider: vi.fn(), setLanguageConfiguration: vi.fn() },
    typescript: { typescriptDefaults: language(false), javascriptDefaults: language(true) },
  };
});
vi.mock("monaco-editor", () => api);
vi.mock("@monaco-editor/react", async () => {
  const { useLayoutEffect } = await import("react");
  return {
    loader: { config: vi.fn() },
    default: function Editor({ beforeMount }: { beforeMount: (monaco: typeof api) => void }) {
      useLayoutEffect(() => { beforeMount(api); }, []);
      return createElement("div", { "data-editor": true });
    },
  };
});
vi.mock("./ChatHtmlPreview", () => ({ ChatHtmlPreviewFrame: vi.fn() }));
vi.mock("./MarkdownView", () => ({ MarkdownView: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("性能设置保存失败时恢复原档，迟到的失败不覆盖新选择", async () => {
  vi.useFakeTimers();
  const { setPerformanceMode } = useSettingsStore.getState();
  const save = vi.fn().mockRejectedValueOnce(new Error("save failed"));
  try {
    setPerformanceMode("full");
    vi.stubGlobal("electronAPI", { settings: { set: save } });
    setPerformanceMode("lite");
    await Promise.resolve();
    expect(useSettingsStore.getState().performanceProfile.tier).toBe("full");
    expect(document.documentElement.dataset.perfTier).toBe("full");
    let reject!: (error: Error) => void;
    save.mockImplementationOnce(() => new Promise((_, fail) => { reject = fail; })).mockResolvedValueOnce(undefined);
    setPerformanceMode("lite");
    setPerformanceMode("balanced");
    reject(new Error("late"));
    await Promise.resolve();
    expect(useSettingsStore.getState().performanceProfile.tier).toBe("balanced");
    expect(document.documentElement.dataset.perfTier).toBe("balanced");
  } finally {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  }
});

it.each(["lite", "balanced", "full"] as const)("从 %s 初始化并在同一编辑器中切换三档诊断", async initial => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { file: { readContent: async () => ({ ok: true, content: "let x", hash: "v" }) } });
  const host = document.createElement("div");
  const root = createRoot(host);
  const { setPerformanceMode } = useSettingsStore.getState();
  const check = (mode: string) => {
    expect(api.typescript.typescriptDefaults.getDiagnosticsOptions()).toEqual({
      noSemanticValidation: mode !== "full", noSyntaxValidation: mode === "lite", onlyVisible: true,
    });
    expect(api.typescript.javascriptDefaults.getDiagnosticsOptions()).toEqual({
      noSemanticValidation: true, noSyntaxValidation: mode === "lite", onlyVisible: true,
    });
  };
  try {
    setPerformanceMode(initial);
    await act(async () => root.render(createElement(EditorPanel, { filePath: "/test.ts", fileName: "test.ts" })));
    const instance = host.querySelector("[data-editor]");
    expect(instance).toBeTruthy();
    check(initial);
    for (const mode of ["lite", "balanced", "lite", "full"] as const) {
      await act(async () => setPerformanceMode(mode));
      expect(host.querySelector("[data-editor]")).toBe(instance);
      check(mode);
    }
  } finally {
    await act(async () => root.unmount());
  }
});
