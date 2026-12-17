import fs, { type WriteStream } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { emHome } from "../../utils/paths";
import { hasCredentialMarker, maskSecrets } from "../../utils/secret-mask";

export const FOREGROUND_OUTPUT_BYTES = 8 * 1024;
const EDGE_BYTES = FOREGROUND_OUTPUT_BYTES / 4;
const LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LOG_CLOSE_TIMEOUT_MS = 5_000;
const logName = /^foreground-[0-9a-f-]{36}\.log$/;
const activeLogs = new Set<string>();

function logDirectory(): string {
  // Resolve the application's data directory before creating or opening a log.
  // In particular, no part of the log pathname is controlled by the command/cwd.
  const home = path.resolve(emHome());
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const dir = path.join(fs.realpathSync.native(home), "foreground-shell-logs");
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync.native(dir) !== dir) {
    throw new Error("命令日志目录已被重定向");
  }
  const cutoff = Date.now() - LOG_RETENTION_MS;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile() || !logName.test(entry.name)) continue;
    const filename = path.join(dir, entry.name);
    if (activeLogs.has(filename)) continue;
    try {
      if (fs.lstatSync(filename).mtimeMs < cutoff) fs.unlinkSync(filename);
    } catch { /* A previous log may have already been removed. */ }
  }
  return dir;
}

class StreamPreview {
  private readonly head = Buffer.alloc(EDGE_BYTES + 1);
  private readonly tail = Buffer.alloc(EDGE_BYTES + 1);
  private bytes = 0;
  private mayContainSecret = false;
  private markerBoundary = "";

  push(chunk: Buffer): void {
    if (!this.mayContainSecret) {
      const text = this.markerBoundary + chunk.toString("utf8");
      this.mayContainSecret = hasCredentialMarker(text);
      this.markerBoundary = this.mayContainSecret ? "" : text.slice(-32);
    }
    if (this.bytes < this.head.length) chunk.copy(this.head, this.bytes);
    if (chunk.length >= this.tail.length) {
      chunk.copy(this.tail, 0, chunk.length - this.tail.length);
    } else {
      this.tail.copyWithin(0, chunk.length);
      chunk.copy(this.tail, this.tail.length - chunk.length);
    }
    this.bytes += chunk.length;
  }

  preview() {
    const headBytes = Math.min(EDGE_BYTES, this.bytes);
    const tailBytes = Math.max(0, Math.min(EDGE_BYTES, this.bytes - headBytes));
    if (this.bytes <= 2 * EDGE_BYTES) {
      return { head: Buffer.concat([this.head.subarray(0, headBytes), this.tail.subarray(this.tail.length - tailBytes)]).toString("utf8"),
        tail: "", omitted: 0 };
    }
    let head = new StringDecoder("utf8").write(this.head.subarray(0, headBytes));
    const retainedHeadBytes = Buffer.byteLength(head);
    if (this.mayContainSecret && this.head[headBytes] !== 10) {
      // Let the existing masker recognize a value cut short, or a URL whose
      // final '@' lies beyond the preview. Discard the synthetic suffix after.
      const boundary = head.lastIndexOf("\n") + 1;
      const suffix = "MOMENTUM_PREVIEW_BOUNDARY@";
      const last = maskSecrets(head.slice(boundary) + suffix);
      head = head.slice(0, boundary) + (last.endsWith(suffix) ? last.slice(0, -suffix.length) : last.replace(/@\s*$/, ""));
    }
    let start = this.tail.length - tailBytes;
    // The missing beginning of this line could contain a sensitive key.
    if (this.mayContainSecret && this.tail[start - 1] !== 10) {
      const nextLine = this.tail.indexOf(10, start);
      start = nextLine < 0 ? this.tail.length : nextLine + 1;
    }
    while (start < this.tail.length && (this.tail[start]! & 0xc0) === 0x80) start++;
    const tail = this.tail.toString("utf8", start);
    return { head, tail, omitted: this.bytes - retainedHeadBytes - Buffer.byteLength(tail) };
  }
}

type Channel = "stdout" | "stderr";

/** Retain bounded previews and the initial chunks until the overflow file opens. */
export class ForegroundOutput {
  private readonly previews = { stdout: new StreamPreview(), stderr: new StreamPreview() };
  private initial = Buffer.alloc(FOREGROUND_OUTPUT_BYTES);
  private short = { stdout: Buffer.alloc(FOREGROUND_OUTPUT_BYTES), stderr: Buffer.alloc(FOREGROUND_OUTPUT_BYTES) };
  private readonly channelBytes = { stdout: 0, stderr: 0 };
  private bytes = 0;
  private logPath?: string;
  private log?: WriteStream;
  private logClosed?: Promise<void>;
  private logFailed = false;

  constructor(private readonly setPaused: (paused: boolean) => void) {}

  push(channel: Channel, text: string): void {
    if (!text) return;
    const chunk = Buffer.from(text, "utf8");
    this.previews[channel].push(chunk);
    const previous = this.bytes;
    this.bytes += chunk.length;
    if (this.bytes <= FOREGROUND_OUTPUT_BYTES) {
      chunk.copy(this.initial, previous);
      chunk.copy(this.short[channel], this.channelBytes[channel]);
      this.channelBytes[channel] += chunk.length;
      return;
    }
    if (previous <= FOREGROUND_OUTPUT_BYTES) {
      this.openLog();
      this.write(this.initial.subarray(0, previous));
      this.initial = Buffer.alloc(0);
      this.short = { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) };
    }
    this.write(chunk);
  }

  private openLog(): void {
    try {
      const filename = path.join(logDirectory(), "foreground-" + randomUUID() + ".log");
      const stream = fs.createWriteStream(filename, { flags: "wx", mode: 0o600 });
      this.logPath = filename;
      this.log = stream;
      activeLogs.add(filename);
      let created = false;
      stream.once("open", () => { created = true; });
      stream.on("error", () => {
        this.logFailed = true;
        this.setPaused(false);
      });
      stream.on("drain", () => this.setPaused(false));
      this.logClosed = new Promise<void>(resolve => stream.once("close", () => {
        activeLogs.delete(filename);
        if (created && this.logFailed) {
          try { fs.unlinkSync(filename); } catch { /* Leave cleanup to the next sweep. */ }
        }
        resolve();
      }));
    } catch {
      this.logFailed = true;
    }
  }

  private write(chunk: Buffer): void {
    if (this.log && !this.logFailed && chunk.length && !this.log.write(chunk)) this.setPaused(true);
  }

  async finish() {
    this.log?.end();
    if (this.logClosed) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        this.logClosed,
        new Promise<void>(resolve => {
          timer = setTimeout(() => {
            this.logFailed = true;
            this.log?.destroy();
            resolve();
          }, LOG_CLOSE_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timer);
    }
    if (this.bytes <= FOREGROUND_OUTPUT_BYTES) {
      return {
        stdout: this.short.stdout.toString("utf8", 0, this.channelBytes.stdout),
        stderr: this.short.stderr.toString("utf8", 0, this.channelBytes.stderr),
        omitted: 0,
      };
    }
    const preview = (channel: Channel) => {
      const { head, tail, omitted } = this.previews[channel].preview();
      return { text: omitted ? head + "\n[…]\n" + tail : head + tail, omitted };
    };
    const stdout = preview("stdout");
    const stderr = preview("stderr");
    return { stdout: stdout.text, stderr: stderr.text, omitted: stdout.omitted + stderr.omitted,
      logPath: this.logFailed ? undefined : this.logPath };
  }
}
