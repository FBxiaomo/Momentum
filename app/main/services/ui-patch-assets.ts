import { net, protocol } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readUiPatchFile, type UiPatchBundle } from "./ui-patch-store";

const types: Record<string, string> = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  svg: "image/svg+xml", png: "image/png", ico: "image/x-icon", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif", woff2: "font/woff2", woff: "font/woff",
  ttf: "font/ttf", txt: "text/plain; charset=utf-8",
};

/** 保留原入口和存储源。只接管打包的 renderer/dist，编辑器和其他本地文件仍由 Electron 读取。 */
export class UiPatchAssets {
  private active?: { bundle: UiPatchBundle; files: Map<string, UiPatchBundle["files"][number]> };
  constructor(private readonly root: string, private readonly invalid: (revision: number) => void) {}

  get revision() { return this.active?.bundle.revision ?? 0; }

  use(bundle: UiPatchBundle | null) {
    if (!bundle) {
      if (this.active) protocol.unhandle("file");
      this.active = undefined;
      return;
    }
    if (!this.active) protocol.handle("file", request => this.serve(request));
    this.active = { bundle, files: new Map(bundle.files.map(file => [file.path, file])) };
  }

  private async serve(request: Request): Promise<Response> {
    const active = this.active;
    const original = () => net.fetch(request, { bypassCustomProtocolHandlers: true });
    if (!active) return original();
    let relative: string;
    try {
      relative = path.relative(this.root, fileURLToPath(request.url)).split(path.sep).join("/");
    } catch { return new Response(null, { status: 400 }); }
    if (relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)) return original();
    const item = active.files.get(relative);
    // 不允许在不同修订间混用脚本，也不接受来自页面的任意磁盘路径。
    if (!item) return new Response(null, { status: 404 });
    try {
      const bytes = await readUiPatchFile(active.bundle.dir, item);
      return new Response(new Uint8Array(bytes), { headers: {
        "content-type": types[path.extname(relative).slice(1)] ?? "application/octet-stream",
        "cache-control": "no-store", "x-content-type-options": "nosniff",
      } });
    } catch {
      this.invalid(active.bundle.revision);
      return new Response(null, { status: 500 });
    }
  }
}
