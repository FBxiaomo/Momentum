import { describe, expect, it, vi } from "vitest";
import { gitWorkbenchApi } from "./git-workbench-api";

describe("git workbench preload", () => {
  it("routes selected commits to the exact session-bound project", async () => {
    const invoke = vi.fn(async () => ({ commit: "abc" }));
    const api = gitWorkbenchApi({ invoke });
    const file = { path: "src/a.ts", revision: "file-version" };
    const request = { revision: "branch-version", message: "Save", files: [file] };
    await api.commitDiff("project", file, request.revision, "session");
    expect(invoke).toHaveBeenCalledWith("project:commit-diff", "project", file, request.revision, "session");
    await api.commitSelected("project", request, "session");
    expect(invoke).toHaveBeenCalledWith("project:commit-selected", "project", request, "session");
    await api.commitGenerateMessage("project", { revision: request.revision, files: request.files }, "request", "session");
    expect(invoke).toHaveBeenCalledWith("project:commit-generate-message", "project", { revision: request.revision, files: request.files }, "request", "session");
    await api.commitCancelMessage("request");
    expect(invoke).toHaveBeenCalledWith("project:commit-cancel-message", "request");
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