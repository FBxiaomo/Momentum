import { describe, expect, it, vi } from "vitest";
import { gitWorkbenchApi } from "./git-workbench-api";

describe("git workbench preload", () => {
  it("routes selected commits to the exact session-bound project", async () => {
    const invoke = vi.fn(async () => ({ commit: "abc" }));
    const api = gitWorkbenchApi({ invoke });
    const request = { revision: "version", message: "Save", paths: ["src/a.ts"] };
    await api.commitSelected("project", request, "session");
    expect(invoke).toHaveBeenCalledWith("project:commit-selected", "project", request, "session");
  });
  it("forwards pinned merge revisions and AI route without altering the request", async () => {
    const invoke = vi.fn(async () => undefined);
    const api = gitWorkbenchApi({ invoke });
    const pins = { source: "feature", target: "main", sourceOid: "a", targetOid: "b" };
    await api.mergeStart("project", pins, "auto");
    expect(invoke).toHaveBeenCalledWith("project:merge-start", "project", pins, "auto");
    const model = { provider: "configured", modelId: "model", route: "revision" };
    await api.mergeAiPropose("project", "draft", "code.ts", model);
    expect(invoke).toHaveBeenCalledWith("project:merge-ai-propose", "project", "draft", "code.ts", model);
  });
});