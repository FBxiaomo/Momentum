// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProviderForm, type ProviderFormHandle } from "./ProviderSettings";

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

it("fetches on key blur, excludes existing IDs, applies missing limits and saves once", async () => {
  discover.mockResolvedValue({ models: [{ id: "a", name: "Duplicate" }, { id: "b", name: "Beta", contextWindow: 64000 }] });
  const key = host.querySelector<HTMLInputElement>('input[type="password"]')!;
  act(() => key.focus());
  type('input[type="password"]', "new-key");
  await act(async () => key.blur());
  expect(discover).toHaveBeenCalledOnce();
  expect(host.querySelectorAll(".catalog-import .catalog-line .catalog-name")).toHaveLength(1);
  await click(".catalog-import .catalog-name");
  expect(host.querySelector<HTMLButtonElement>(".catalog-import .btn-accent")!.disabled).toBe(true);
  type(".catalog-limits input", "8192");
  await click(".catalog-import .btn-accent");
  await click(".catalog-line:last-child .catalog-name");
  await act(async () => { await form.current!.save(); });
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    model: "b", models: ["a", "b"], extraModels: [
      { id: "a", name: "First", contextWindow: 32000, maxTokens: 4000 },
      { id: "b", name: "Beta", contextWindow: 64000, maxTokens: 8192 },
    ],
  }));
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
