// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProjectTerminal } from "./ProjectTerminal";

it("keeps terminal streams scoped to one command, remembers local history and cancels on unmount", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let stdout!: (event: { line: string; runId: string }) => void;
  let finish!: (result: { code: number }) => void;
  const exec = vi.fn((_project: string, _text: string, _id: string) =>
    new Promise<{ code: number }>(resolve => { finish = resolve; }));
  const cancel = vi.fn(async () => {});
  const unsubscribe = vi.fn();
  vi.stubGlobal("electronAPI", { shell: { exec, cancel,
    onStdout: (callback: typeof stdout) => { stdout = callback; return unsubscribe; }, onStderr: () => unsubscribe } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (active: boolean) => createElement(ProjectTerminal, { project: "/test", active, onRunning });
  const onRunning = vi.fn();
  try {
    await act(async () => root.render(render(true)));
    const input = host.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "echo hi");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await submit();
    const id = exec.mock.calls[0]![2];
    expect(exec).toHaveBeenCalledWith("/test", "echo hi", id);
    await act(async () => root.render(render(false)));
    await act(async () => {
      stdout({ runId: "different", line: "unrelated" });
      stdout({ runId: id, line: "expected" });
      finish({ code: 0 });
      await new Promise<void>(done => requestAnimationFrame(() => done()));
    });
    await act(async () => root.render(render(true)));
    expect(host.textContent).toContain("expected");
    expect(host.textContent).not.toContain("unrelated");
    await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
    expect(input.value).toBe("echo hi");
    await submit();
    expect(exec.mock.calls[1]![2]).not.toBe(id);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
  expect(cancel).toHaveBeenCalledExactlyOnceWith(exec.mock.calls[1]![2]);
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});
