// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProviderForm, type ProviderFormHandle } from "./ProviderSettings";
import { uiText } from "../../lib/i18n";

const discover = vi.fn();
const save = vi.fn();
const form = createRef<ProviderFormHandle>();
let host: HTMLDivElement;
let root: Root;
const click = async (selector: string) => {
  await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
};
function type(selector: string, value: string) {
  const element = host.querySelector<HTMLInputElement>(selector)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("electronAPI", { settings: { discoverModels: discover }, agent: { getModelThinkingSupport: async () => null } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(ProviderForm, {
    ref: form, onSave: save, initial: {
      id: "demo", presetId: "custom", name: "Demo", apiKey: "old", baseUrl: "https://example.org/v1",
      apiType: "openai-completions", model: "a", models: ["a"], createdAt: 1,
      extraModels: [{ id: "a", name: "First", contextWindow: 32000, maxTokens: 4000 }],
    },
  })));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("defaults a missing output limit to the known context cap and saves once", async () => {
  discover.mockResolvedValue({ models: [{ id: "a", name: "Duplicate" }, { id: "b", name: "Beta", contextWindow: 64000 }] });
  const key = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  act(() => key.focus());
  type('input[type="password"]', "new-key");
  await act(async () => key.blur());
  expect(discover).toHaveBeenCalledOnce();
  expect(host.querySelectorAll(".catalog-import .catalog-line .catalog-name")).toHaveLength(1);
  expect(host.querySelector(".catalog-import .catalog-line:last-child > small")?.textContent).toBe("64000");
  await click(".catalog-import .catalog-name");
  expect(host.querySelector<HTMLButtonElement>(".catalog-import .btn-accent")!.disabled).toBe(false);
  expect(host.querySelector(".catalog-limits")).toBeNull();
  expect(host.textContent).not.toContain(uiText("ui.ModelManager.maximumOutput"));
  await click(".catalog-import .btn-accent");
  await click(".catalog-line:last-child .catalog-name");
  await act(async () => { await form.current!.save(); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    model: "b", models: ["a", "b"], extraModels: [
      { id: "a", name: "First", contextWindow: 32000, maxTokens: 4000 },
      { id: "b", name: "Beta", contextWindow: 64000, maxTokens: 64000 },
    ],
  }));
});

it("adds models with unknown limits without extra inputs and shows defaults in the per-model editor", async () => {
  discover.mockResolvedValue({ models: [{ id: "c", name: "Gamma" }] });
  await click(".catalog-title button");
  expect(host.querySelector(".catalog-import .catalog-line:last-child > small")).toBeNull();
  await click(".catalog-import .catalog-name");
  expect(host.querySelector<HTMLButtonElement>(".catalog-import .btn-accent")!.disabled).toBe(false);
  expect(host.querySelector(".catalog-limits")).toBeNull();
  expect(host.textContent).not.toContain(uiText("ui.ModelManager.contextWindow"));
  expect(host.textContent).not.toContain(uiText("ui.ModelManager.maximumOutput"));
  await click(".catalog-import .btn-accent");
  expect(host.querySelector(".catalog-import")).toBeNull();
  await click(".catalog-manager .catalog-line:last-child [data-tone=quiet]");
  const limits = [...host.querySelectorAll(".catalog-editor button[aria-haspopup=listbox]")].map(button => button.textContent?.trim());
  expect(limits).toEqual(["128K", "128K"]);
  await act(async () => { await form.current!.save(); });
  expect(save.mock.calls[0]?.[0].extraModels[1]).toMatchObject({ id: "c", name: "Gamma", contextWindow: 131072, maxTokens: 131072 });
});

it("shows searchable display names beside untouched IDs and saves both", async () => {
  const id = "deepseek-v4.1-flash-1214";
  const name = "DeepSeek V4.1 Flash 1214";
  discover.mockResolvedValue({ models: [{ id, name: id, contextWindow: 64000, maxTokens: 8192 }] });
  await click(".catalog-title button");
  type(".catalog-import input[type=search]", "V4.1 Flash");
  expect(host.querySelector(".catalog-import .catalog-name strong")?.textContent).toBe(id);
  expect(host.querySelector(".catalog-import .catalog-name small")?.textContent).toBe(name);
  await click(".catalog-import .catalog-name");
  await click(".catalog-import .btn-accent");
  await act(async () => { await form.current!.save(); });
  expect(save.mock.calls[0]?.[0].extraModels[1]).toMatchObject({ id, name });
});

it("updates the manual suggestion without overwriting a custom name", async () => {
  await click(".catalog-actions button");
  const id = ".catalog-editor .grid > div:first-child input";
  const name = ".catalog-editor .grid > div:nth-child(2) input";
  for (const [raw, label] of [
    ["claude-haiku-5.5", "Claude Haiku 5.5"], ["glm-5.3-flashx", "GLM 5.3 FlashX"],
    ["kimi-k2.7-code", "Kimi K2.7 Code"], ["gpt-6-luna", "GPT 6 Luna"],
  ] as const) {
    type(id, raw);
    expect(host.querySelector<HTMLInputElement>(name)?.placeholder).toBe(label);
  }
  type(name, "我的 GPT-6");
  type(id, "gpt-6");
  expect(host.querySelector<HTMLInputElement>(name)?.value).toBe("我的 GPT-6");
});

it("drops stale responses and never forwards a saved key to an edited URL", async () => {
  let resolve!: (value: unknown) => void;
  discover.mockReturnValue(new Promise(r => { resolve = r; }));
  await click(".catalog-title button");
  type('input[id$="-endpoint"]', "https://changed.example.org/v1");
  await act(async () => resolve({ models: [{ id: "stale", name: "Stale" }] }));
  expect(host.querySelector(".catalog-import")).toBeNull();
  await click(".catalog-title button");
  expect(discover).toHaveBeenCalledOnce();
});

it("cancels a manual addition without inserting a blank model", async () => {
  await click(".catalog-actions button");
  await click('.catalog-editor button[data-tone="quiet"]');
  await act(async () => { await form.current!.save(); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ model: "a", models: ["a"] }));
});

it("keeps policy controls collapsed by default and saves manual limits independently of retries", async () => {
  expect(host.querySelector(".policy-body")).toBeNull();
  await click(".policy-heading");
  expect(host.querySelectorAll(".policy-body [role=slider]")).toHaveLength(0);
  await click(".policy-body [role=switch]");
  await click(".policy-advanced-toggle");
  expect(host.querySelectorAll(".policy-body [role=slider]")).toHaveLength(3);
  type(".policy-body input", "40");
  await click(".policy-advanced .policy-row [role=switch]");
  expect(host.querySelectorAll(".policy-body [role=slider]")).toHaveLength(1);
  await click(".policy-heading");
  await act(async () => { await form.current!.save(); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    requestPolicy: { smart: false, rpm: 40, concurrency: 3, retries: 0, recoverySeconds: 60 },
  }));
});

it("steps the request limit from automatic, restores automatic at zero and respects the maximum", async () => {
  await click(".policy-heading");
  await click(".policy-advanced-toggle");
  const input = host.querySelector<HTMLInputElement>(".policy-body input")!;
  const controls = ".policy-body .provider-number-controls";
  const up = controls + " button:first-of-type";
  const down = controls + " button:last-of-type";
  expect(input.value).toBe("");
  expect(input.placeholder).toBeTruthy();
  expect(host.querySelector<HTMLButtonElement>(down)!.disabled).toBe(true);
  await click(up);
  expect(input.value).toBe("1");
  await click(down);
  expect(input.value).toBe("");
  type(".policy-body input", "99999");
  await click(up);
  expect(input.value).toBe("100000");
  expect(host.querySelector<HTMLButtonElement>(up)!.disabled).toBe(true);
  await click(down);
  expect(input.value).toBe("99999");
  expect(save).not.toHaveBeenCalled();
});
