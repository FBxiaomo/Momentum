import path from "node:path";
import { z } from "zod";
import type { SquadCall, SquadRole } from "../../../shared/squad-team";

export const fileTypes = new Set([".txt", ".md", ".json", ".csv", ".ts", ".tsx", ".js", ".jsx", ".html", ".css", ".py",
  ".go", ".java", ".rs", ".sql", ".cpp", ".c", ".vue", ".glsl", ".wgsl", ".obj", ".mtl", ".svg", ".patch", ".diff"]);
const fileName = z.string().trim().min(1).max(100).refine(name => /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u.test(name) &&
  !name.includes("..") && !/^(?:con|prn|aux|nul|com\d|lpt\d)\./i.test(name) && fileTypes.has(path.extname(name).toLowerCase()));
const workspace = z.object({
  summary: z.string().trim().min(1).max(3000),
  files: z.array(z.object({ name: fileName, content: z.string().min(1).max(24000) }).strict()).min(1).max(6),
}).strict();
export interface ProducedFile { author: SquadRole; callId: string; name: string; content: string }

export function outputFiles(call: SquadCall) {
  if (call.step !== "produce" || !call.text) throw Error("SQUAD_PROTOCOL");
  const text = call.text;
  const candidate = text.replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  let raw: unknown;
  if (candidate.startsWith("{")) {
    try { raw = JSON.parse(candidate); }
    catch { if (/^\{\s*"(?:files|summary)"\s*:/.test(candidate)) throw Error("SQUAD_PROTOCOL"); }
  }
  const from = { author: call.role, callId: call.id };
  if (typeof raw === "object" && raw && "files" in raw) {
    const result = workspace.safeParse(raw);
    if (!result.success) throw Error("SQUAD_PROTOCOL");
    const paths = new Set<string>();
    const files = result.data.files.map(file => {
      const key = file.name.normalize("NFC").toLowerCase();
      if (paths.has(key) || !file.content.trim() || Buffer.from(file.content).toString() !== file.content ||
        file.content.includes("\0")) throw Error("SQUAD_PROTOCOL");
      paths.add(key);
      return { ...from, ...file };
    });
    return { files, summary: result.data.summary };
  }
  const name = /^(diff --git |--- .+\r?\n\+\+\+ )/.test(text) ? "changes.patch" : "report.md";
  return { files: [{ ...from, name, content: text }], summary: text };
}
