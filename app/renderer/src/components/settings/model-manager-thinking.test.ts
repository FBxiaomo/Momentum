// @vitest-environment happy-dom
/**
 * 模型编辑表单的思考档位：读取到模型能力后，不支持的档位置灰不可点，默认只勾选支持的档位。
 *
 * 断言用「第几个档位框 + disabled + aria-checked」而不是文案：文案随语言变，档位顺序是
 * THINKING_ORDER 去掉 off（minimal / low / medium / high / xhigh / max）。
 */
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ExtraModelCapability } from "@shared/platform-presets";
import { ModelManager, type ModelEdits } from "./ModelManager";

const support = vi.fn<(modelId: string, provider?: string, intrinsic?: boolean) => Promise<string[] | null>>();
let host: HTMLDivElement;
let root: Root;

function mount(extraModels: Array<string | ExtraModelCapability>) {
  return act(async () => root.render(createElement(ModelManager, {
    resolveRef: createRef<() => ModelEdits | undefined>(),
    onEditing: () => {},
    onDirty: () => {},
    fallbackIds: [],
    isCustom: true,
    officialModels: null,
    defaultModel: "m1",
    extraModels,
    providerId: "custom-1",
    onDefaultModelChange: () => {},
    onChange: () => {},
  })));
}

/** 打开首个模型的编辑表单，并推进能力查询的防抖窗口 */
async function openEditor() {
  await act(async () => host.querySelector<HTMLButtonElement>(".catalog-line .settings-action")!.click());
  await act(async () => {
    vi.advanceTimersByTime(400);
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** 表单里最后 6 个勾选框 = 思考档位 [disabled, aria-checked] */
function levelBoxes(): Array<[boolean, string | null]> {
  return [...host.querySelectorAll<HTMLButtonElement>(".catalog-editor [role=checkbox]")]
    .slice(-6)
    .map(box => [box.disabled, box.getAttribute("aria-checked")]);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { agent: { getModelThinkingSupport: support } });
  // 只伪造 setTimeout：防抖用它，React 调度器的通道不受影响
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("读取到模型支持的档位后，不支持的置灰不可点，默认只勾选支持的", async () => {
  support.mockResolvedValue(["off", "low", "high"]);
  await mount([{ id: "m1", name: "M1", contextWindow: 32000, maxTokens: 4000 }]);
  await openEditor();
  expect(support).toHaveBeenCalledWith("m1", "custom-1", true);
  expect(levelBoxes()).toEqual([
    [true, "false"],  // minimal
    [false, "true"],  // low
    [true, "false"],  // medium
    [false, "true"],  // high
    [true, "false"],  // xhigh
    [true, "false"],  // max
  ]);
  const boxes = host.querySelectorAll<HTMLButtonElement>(".catalog-editor [role=checkbox]");
  const levels = [...boxes].slice(-6);
  await act(async () => levels[2]!.click()); // medium：置灰，点了也不变
  await act(async () => levels[1]!.click()); // low：可用档位照常勾选/取消
  expect(levels[2]!.getAttribute("aria-checked")).toBe("false");
  expect(levels[1]!.getAttribute("aria-checked")).toBe("false");
});

it("已声明的档位保留，但模型不支持的档位会被剔除并置灰", async () => {
  support.mockResolvedValue(["low", "high"]);
  await mount([{
    id: "m1", name: "M1", contextWindow: 32000, maxTokens: 4000,
    thinkingLevelMap: { medium: "medium", high: "high" },
  }]);
  await openEditor();
  expect(levelBoxes()).toEqual([
    [true, "false"],  // minimal
    [false, "false"], // low：模型支持、但用户没声明 → 可选不勾
    [true, "false"],  // medium：已声明但不被模型支持 → 剔除
    [false, "true"],  // high
    [true, "false"],  // xhigh
    [true, "false"],  // max
  ]);
});

it("读不到模型能力时保持全部档位可选（不改用户声明）", async () => {
  support.mockResolvedValue(null);
  await mount([{ id: "m1", name: "M1", contextWindow: 32000, maxTokens: 4000 }]);
  await openEditor();
  expect(levelBoxes()).toEqual([
    [false, "true"], [false, "true"], [false, "true"],
    [false, "true"], [false, "true"], [false, "true"],
  ]);
});
