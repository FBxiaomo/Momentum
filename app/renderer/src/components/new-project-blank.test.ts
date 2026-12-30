// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { NewProjectDialog } from "./NewProjectDialog";
import { freshCreationData } from "./new-project/creation-rules";
import { PROJECT_DRAFT_KEY } from "./new-project/project-draft";

const model = vi.hoisted(() => ({
  askForm: vi.fn(),
  startSession: vi.fn(),
  disposeFormRequests: vi.fn(),
}));
vi.mock("./new-project/useMintChat", () => ({ useMintChat: () => model }));

it("a blank creation uses only the name and location even with guided defaults", async () => {
  const project = { id: "empty", name: "白板", path: "/fixture/白板", creationKind: "blank" };
  const create = vi.fn().mockResolvedValue(project);
  const saveProfile = vi.fn();
  const onCreated = vi.fn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const previous = window.electronAPI;
  Object.defineProperty(window, "electronAPI", { configurable: true, value: {
    project: { create, saveProfile, checkDir: vi.fn().mockResolvedValue({ conflict: false }) },
  } });
  sessionStorage.setItem(PROJECT_DRAFT_KEY, JSON.stringify({
    data: { ...freshCreationData(), name: "白板", dir: "/fixture" }, step: 0,
  }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  vi.useFakeTimers();
  try {
    await act(async () => { root.render(createElement(NewProjectDialog, { onClose: vi.fn(), onCreated })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); });
    const blank = document.querySelector<HTMLButtonElement>(".creation-wizard-direct");
    expect(blank?.disabled).toBe(false);
    await act(async () => { blank!.click(); });
    expect(create).toHaveBeenCalledExactlyOnceWith({ name: "白板", path: "/fixture", kind: "blank" });
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(project);
    expect(saveProfile).not.toHaveBeenCalled();
    expect(model.askForm).not.toHaveBeenCalled();
    expect(model.startSession).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(PROJECT_DRAFT_KEY)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    sessionStorage.removeItem(PROJECT_DRAFT_KEY);
    Object.defineProperty(window, "electronAPI", { configurable: true, value: previous });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("opens legacy feature drafts inline, keeps the inputs on back, and creates only on final confirmation", async () => {
  const data = { ...freshCreationData(), name: "Forest", dir: "/fixture", features: [{ name: "Trail notes" }] };
  const project = { id: "forest", name: data.name, path: "/fixture/Forest" };
  const create = vi.fn().mockResolvedValue(project);
  const saveProfile = vi.fn().mockResolvedValue({ ok: true, creationRevision: "a".repeat(64) });
  const onCreated = vi.fn();
  const previous = window.electronAPI;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  model.startSession.mockResolvedValue({ sessionId: "first" });
  Object.defineProperty(window, "electronAPI", { configurable: true, value: {
    project: {
      create, saveProfile, checkDir: vi.fn().mockResolvedValue({ conflict: false }),
      get: vi.fn().mockResolvedValue({ ...project, exists: true, canResumeCreation: true, status: "setup" }),
    },
  } });
  sessionStorage.setItem(PROJECT_DRAFT_KEY, JSON.stringify({ data, step: 1 }));
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const click = (selector: string) => act(async () => {
    const target = document.querySelector<HTMLButtonElement>(selector)!;
    expect(target.disabled).toBe(false);
    target.click();
  });
  try {
    await act(async () => { root.render(createElement(NewProjectDialog, { onClose: vi.fn(), onCreated })); });
    expect(document.querySelector(".creation-features-toggle")?.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".creation-target-field")?.hasAttribute("hidden")).toBe(true);
    await click(".creation-wizard-next");
    expect(document.querySelector(".creation-style-choice")).toBeTruthy();
    expect(document.querySelector(".creation-style-dialog")).toBeNull();
    expect(document.querySelectorAll(".creation-review select")).toHaveLength(4);
    expect(document.querySelector(".creation-wizard-direct")).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(PROJECT_DRAFT_KEY)!).step).toBe(2);
    await act(async () => {
      document.querySelector(".creation-wizard-next")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    });
    expect(create).not.toHaveBeenCalled();
    await click(".creation-wizard-previous");
    await act(async () => {
      document.querySelector(".creation-wizard-direct")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    });
    expect(document.querySelector<HTMLInputElement>(".creation-feature-row input")?.value).toBe("Trail notes");
    expect(create).not.toHaveBeenCalled();

    await click(".creation-platform-trigger");
    const options = document.querySelectorAll<HTMLButtonElement>(".creation-target-options button");
    expect(options).toHaveLength(9);
    await act(async () => { options[2]!.click(); });
    await act(async () => { options[0]!.click(); });
    await act(async () => { options[2]!.click(); }); // Keep at least one platform.
    await click(".creation-wizard-next");
    expect(document.querySelector(".creation-style-choice")).toBeNull();
    expect(JSON.parse(sessionStorage.getItem(PROJECT_DRAFT_KEY)!).data.targets).toEqual(["cli"]);
    expect(create).not.toHaveBeenCalled();
    await click(".creation-wizard-next");
    expect(create).toHaveBeenCalledExactlyOnceWith({ name: "Forest", path: "/fixture", directoryName: "Forest" });
    expect(saveProfile).toHaveBeenCalledWith(project.path, expect.any(String), undefined);
    expect(model.startSession).toHaveBeenCalledWith(expect.stringContaining("Trail notes"), expect.anything());
    expect(onCreated).toHaveBeenCalledExactlyOnceWith(project, "first");
    expect(sessionStorage.getItem(PROJECT_DRAFT_KEY)).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    sessionStorage.removeItem(PROJECT_DRAFT_KEY);
    Object.defineProperty(window, "electronAPI", { configurable: true, value: previous });
    model.startSession.mockReset();
    vi.unstubAllGlobals();
  }
});
