// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSettingsStore } from "../../stores/settings-store";
import { PredictionSettings } from "./PredictionSettings";
import "../../lib/i18n";

const initial = useSettingsStore.getState();
const fixed = { mode: "fixed", target: { provider: "openai", model: "fixture-small" } } as const;
const nativeAiModels = vi.fn(async () => ({
  chat: [{ ...fixed.target, name: "测试小模型" }], image: [],
}));
const save = vi.fn(async (_key: string, _value: unknown) => {});
let host: HTMLDivElement;
let root: Root;
let original: typeof window.electronAPI;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  original = window.electronAPI;
  Object.assign(window, { electronAPI: { agent: { nativeAiModels }, settings: { set: save } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useSettingsStore.setState({ composerPredictions: true, model: "chat-model", composerPredictionModel: { mode: "session" } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  useSettingsStore.setState(initial, true);
  Object.assign(window, { electronAPI: original });
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("跟随模式不读取额外目录，指定模型只查询聊天目录，保存失败仍保留原选择", async () => {
  await act(async () => root.render(createElement(PredictionSettings)));
  expect(host.textContent).toContain("跟随当前会话");
  expect(nativeAiModels).not.toHaveBeenCalled();
  await act(async () => useSettingsStore.getState().setComposerPredictionModel(fixed));
  expect(nativeAiModels).toHaveBeenCalledWith("chat");
  expect(save).toHaveBeenCalledWith("composerPredictionModel", fixed);
  expect(host.textContent).toContain("测试小模型");
  save.mockRejectedValueOnce(new Error("save failed"));
  await act(async () => { host.querySelector<HTMLButtonElement>('[role="switch"]')!.click(); });
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect(useSettingsStore.getState()).toMatchObject({ model: "chat-model", composerPredictions: true, composerPredictionModel: fixed });
});

it("目录中没有原先的模型时保留指定模式，不自动启用其他模型", async () => {
  useSettingsStore.setState({ composerPredictionModel: fixed });
  nativeAiModels.mockResolvedValueOnce({ chat: [], image: [] });
  await act(async () => root.render(createElement(PredictionSettings)));
  expect(host.textContent).toContain("所选模型不可用");
  expect(host.textContent).toContain("fixture-small");
  expect(save).not.toHaveBeenCalled();
  expect(useSettingsStore.getState().composerPredictionModel).toEqual(fixed);
});

it("模型目录读取失败可以重试，不会替用户选择第一个模型", async () => {
  useSettingsStore.setState({ composerPredictionModel: { mode: "fixed" } });
  nativeAiModels.mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => root.render(createElement(PredictionSettings)));
  expect(host.textContent).toContain("无法读取模型列表");
  await act(async () => { host.querySelector<HTMLButtonElement>("button.settings-action")!.click(); });
  expect(host.textContent).toContain("选择模型后才会开始预测");
  expect(nativeAiModels).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
});

it("跨窗口更换预测模型后，迟到的全局设置快照不能复活旧选择", async () => {
  let finish!: (settings: unknown) => void;
  const pending = new Promise(resolve => { finish = resolve; });
  Object.assign(window.electronAPI.settings, { get: () => pending });
  const loading = useSettingsStore.getState().loadFromElectron();
  useSettingsStore.getState().syncComposerPredictions({ composerPredictions: true, composerPredictionModel: fixed });
  finish({ composerPredictions: false, composerPredictionModel: { mode: "session" }, model: "same-chat" });
  await loading;
  expect(useSettingsStore.getState()).toMatchObject({ composerPredictions: true, composerPredictionModel: fixed, model: "same-chat" });
});

it("指定模型测试只提交路由，不携带聊天内容，展示预测和用量", async () => {
  useSettingsStore.setState({ composerPredictionModel: fixed });
  const testPrediction = vi.fn(async (_request: unknown) => ({ outcome: "ready", text: "还会重复保存吗？", model: "fixture-small",
    elapsedMs: 3405, inputTokens: 123, outputTokens: 14, thinkingTokens: 0 }));
  Object.assign(window.electronAPI, { testPrediction });
  await act(async () => root.render(createElement(PredictionSettings)));
  const button = [...host.querySelectorAll("button")].find(b => b.textContent === "开始测试")!;
  await act(async () => button.click());
  expect(testPrediction).toHaveBeenCalledWith({ requestId: expect.any(String), modelKey: JSON.stringify(["openai", "fixture-small"]), sessionId: undefined });
  expect(host.textContent).toContain("还会重复保存吗？");
  expect(host.textContent).toContain("3405 ms");
  expect(host.textContent).toContain("输入 123");
  expect(host.textContent).toContain("思考 0");
  expect(save).not.toHaveBeenCalled();
  await act(async () => useSettingsStore.setState({ composerPredictionModel: { mode: "session" } }));
  expect(host.textContent).not.toContain("还会重复保存吗？");
});
