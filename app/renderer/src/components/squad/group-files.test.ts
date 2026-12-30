// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { GroupFile, SquadApi } from "@shared/squad";
import { uiI18n, uiText } from "../../lib/i18n";
import { DeliveredFiles, GroupFiles } from "./GroupFiles";

vi.mock("../ui/Toast", () => ({ toast: vi.fn() }));
afterEach(() => vi.unstubAllGlobals());

it("renders verified file actions by message and index, hides script preview, and explains unavailable files", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await uiI18n.changeLanguage("zh-CN");
  const fileAction = vi.fn<SquadApi["fileAction"]>().mockResolvedValue(undefined);
  vi.stubGlobal("electronAPI", { squad: { fileAction } });
  const screen = document.createElement("div");
  const root = createRoot(screen);
  const messageId = crypto.randomUUID();
  const files: GroupFile[] = [
    { path: "场景/index.html", bytes: 2048, workspace: "a".repeat(64), previewable: true },
    { path: "场景/run.cmd", bytes: 270, workspace: "a".repeat(64), previewable: false },
  ];
  try {
    await act(async () => root.render(createElement(GroupFiles, { messageId, files })));
    expect(screen.querySelectorAll(".squad-file-card")).toHaveLength(2);
    expect(screen.textContent).toContain("2.0 KB");
    expect(screen.querySelectorAll(".squad-file-preview")).toHaveLength(1);
    const buttons = screen.querySelectorAll("button");
    expect(buttons).toHaveLength(5);
    for (const button of buttons) await act(async () => button.click());
    expect(fileAction.mock.calls).toEqual([
      [messageId, 0, "preview"], [messageId, 0, "reveal"], [messageId, 0, "copy"],
      [messageId, 1, "reveal"], [messageId, 1, "copy"],
    ]);
    fileAction.mockRejectedValueOnce(Error("SQUAD_FILE"));
    await act(async () => buttons[0]!.click());
    expect(screen.querySelector("[role=alert]")?.textContent).toBe(uiText("squad.file.unavailable"));
    await act(async () => buttons[0]!.click());
    expect(screen.querySelector("[role=alert]")).toBeNull();
    await act(async () => root.render(createElement(GroupFiles, { messageId, files: [] })));
    expect(screen.children).toHaveLength(0);
    const updated = crypto.randomUUID();
    const base = { createdAt: 0, text: "", receipts: [] };
    await act(async () => root.render(createElement(DeliveredFiles, { messages: [
      { ...base, id: messageId, files },
      { ...base, id: updated, files: [{ ...files[0]!, bytes: 4096 }] },
    ] })));
    expect(screen.querySelectorAll(".squad-file-card")).toHaveLength(2);
    expect(screen.textContent).toContain("4.0 KB");
    expect(screen.textContent).not.toContain("2.0 KB");
    await act(async () => screen.querySelector<HTMLButtonElement>(".squad-file-preview")!.click());
    expect(fileAction).toHaveBeenLastCalledWith(updated, 0, "preview");
    await act(async () => screen.querySelectorAll<HTMLButtonElement>(".squad-file-card:last-child button")[0]!.click());
    expect(fileAction).toHaveBeenLastCalledWith(messageId, 1, "reveal");
  } finally { await act(async () => root.unmount()); }
});
