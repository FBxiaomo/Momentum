import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { expect, it, vi } from "vitest";
import { releaseAsset } from "./github-releases";

const fixture = vi.hoisted(() => ({ home: "", handle: vi.fn(), fetch: vi.fn() }));
vi.mock("electron", () => ({
  app: { getVersion: () => "1.0.0" },
  ipcMain: { handle: fixture.handle },
  session: { fromPartition: () => ({ fetch: fixture.fetch }) },
}));
vi.mock("../../shared/edition", () => ({ IS_LITE: true, PRODUCT_NAME: "Momentum Lite" }));
vi.mock("../utils/paths", () => ({ emHome: () => fixture.home }));
vi.mock("./sandbox/windows-execution-manager", () => ({ shutdownWindowsExecutionWorkers: vi.fn() }));
vi.mock("./auto-updater", async importOriginal => ({
  ...await importOriginal<typeof import("./auto-updater")>(), configureUpdateProxy: vi.fn(),
}));

it.runIf(process.platform === "win32" && process.env.MOMENTUM_TEST_LITE_ARCHIVE === "1")(
  "installs the local Lite archive, verifies Git execution, then removes only managed tools", async () => {
    const name = `Momentum-Lite-component-windows-${process.arch}.zip`;
    const archive = path.resolve("dist-electron", name);
    const hash = createHash("sha256");
    for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
    const tag = "v1.0.0";
    const asset = { name, size: fs.statSync(archive).size, state: "uploaded",
      browser_download_url: releaseAsset(tag, name), digest: "sha256:" + hash.digest("hex") };
    fixture.fetch.mockResolvedValueOnce(Response.json({ tag_name: tag, draft: false, prerelease: false, assets: [asset] }))
      .mockImplementationOnce(() => new Response(Readable.toWeb(fs.createReadStream(archive)) as ReadableStream));
    fixture.home = fs.mkdtempSync(path.resolve("temp", "lite-test-"));
    try {
      const { registerLiteComponents } = await import("./lite-components");
      const { joinWindowsRuntime } = await import("./windows-runtime");
      registerLiteComponents("http://localhost:5173");
      const frame = { url: "http://localhost:5173/#/" };
      const invoke = (action: string) => fixture.handle.mock.calls.find(([key]) => key === "lite-components:" + action)![1]({
        senderFrame: frame, sender: { mainFrame: frame },
      });
      expect((await invoke("install")).installed).toBe(true);
      expect((await joinWindowsRuntime())?.root.startsWith(fixture.home)).toBe(true);
      expect((await invoke("remove")).installed).toBe(false);
    } finally {
      fs.rmSync(fixture.home, { recursive: true, force: true });
    }
  }, 420_000,
);
