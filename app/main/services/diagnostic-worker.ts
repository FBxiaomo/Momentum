import { parentPort, workerData } from "node:worker_threads";
import { DiagnosticLog } from "./diagnostic-log";

const { dir, file, hours, note, environment } = workerData;
void new DiagnosticLog(dir).exportZip(file, hours, note, environment)
  .then(result => parentPort!.postMessage(result))
  .catch(() => { process.exitCode = 1; });
