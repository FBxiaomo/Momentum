import { parentPort } from "node:worker_threads";
import { renderArchitecture } from "./chat-diagram-renderer";

parentPort?.on("message", (request: { id?: number; source?: unknown }) => {
  const id = request?.id;
  if (typeof id !== "number") return;
  try {
    const result = renderArchitecture(String(request.source ?? ""));
    parentPort?.postMessage({ id, ...result });
  } catch (e) {
    parentPort?.postMessage({ id, error: e instanceof Error ? e.message : String(e) });
  }
});
