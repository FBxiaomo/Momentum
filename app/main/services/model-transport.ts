import { promisify } from "node:util";
import * as zlib from "node:zlib";
import type { Api, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { opaqueId } from "./performance-metrics";

type Encoding = "gzip" | "zstd";
type Options = Pick<SimpleStreamOptions, "fetch" | "sessionId" | "transport">;
export interface BodyTrace {
  encoding?: Encoding;
  uncompressedBytes?: number;
  requestBytes?: number;
}

const gzip = promisify(zlib.gzip);
const zstd = typeof zlib.zstdCompress === "function" ? promisify(zlib.zstdCompress) : undefined;
const MIN_BYTES = 32 * 1024;
const CAPABILITY_TTL_MS = 30 * 60 * 1000;

// RFC 9110 §12.5.3. Only the server's explicit response header on this POST
// counts. A gzip response, the client's own headers or a wildcard prove nothing.
function acceptedEncoding(header: string | null): Encoding | undefined {
  let selected: Encoding | undefined, quality = 0;
  for (const entry of header?.toLowerCase().split(",") ?? []) {
    const match = /^\s*(gzip|zstd)\s*(?:;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?\s*$/.exec(entry);
    if (!match || (match[1] === "zstd" && !zstd)) continue;
    const q = Number(match[2] ?? 1);
    if (q > quality || (q > 0 && q === quality && match[1] === "zstd")) {
      selected = match[1] as Encoding;
      quality = q;
    }
  }
  return selected;
}

function canEncode(headers: Headers) {
  if (!/^application\/json(?:\s*;|$)/i.test(headers.get("content-type") ?? "")) return false;
  if (["content-encoding", "content-length", "content-md5", "content-digest", "digest", "signature", "signature-input"]
    .some(name => headers.has(name))) return false;
  if (headers.has("authorization") && !/^Bearer\s/i.test(headers.get("authorization")!)) return false;
  return ![...headers.keys()].some(name => /signature|^x-amz-|^x-goog-/i.test(name));
}

/** Per-runtime, short-lived endpoint capabilities. No probing or extra auth requests. */
export class ModelTransport {
  private capabilities = new Map<string, { encoding?: Encoding; expires: number }>();

  clear() { this.capabilities.clear(); }

  options(model: Model<Api>, options: Options, trace: BodyTrace): Options {
    if (model.api === "openai-codex-responses") {
      // Pi reuses the same session/account socket and validates the complete
      // prefix before sending a delta. Omitted transport disables its delta path.
      return options.sessionId && !options.transport ? { transport: "auto" } : {};
    }
    if (options.fetch || (model.api !== "openai-completions" && model.api !== "openai-responses")) return {};
    const endpoint = model.api === "openai-completions" ? "/chat/completions" : "/responses";
    return { fetch: async (input, init) => {
      const original = globalThis.fetch;
      if (init?.method?.toUpperCase() !== "POST" || typeof init.body !== "string" ||
          !(typeof input === "string" || input instanceof URL)) return original(input, init);
      let url: URL;
      try {
        url = new URL(input);
        if (url.origin !== new URL(model.baseUrl).origin || !url.pathname.endsWith(endpoint)) return original(input, init);
      } catch { return original(input, init); }
      const headers = new Headers(init.headers);
      if (!canEncode(headers)) return original(input, init);
      const key = opaqueId(JSON.stringify([model.provider, model.api, url.href]));
      const known = this.capabilities.get(key);
      const current = known && known.expires > Date.now() ? known : undefined;
      const encoding = current?.encoding;
      const size = Buffer.byteLength(init.body);
      trace.uncompressedBytes = trace.requestBytes = size;
      let request: RequestInit = init;
      if (encoding && size >= MIN_BYTES) {
        init.signal?.throwIfAborted();
        const compressed = await (encoding === "gzip" ? gzip(init.body, { level: 3 }) : zstd!(init.body)).catch(() => undefined);
        init.signal?.throwIfAborted();
        if (compressed && compressed.byteLength < size) {
          headers.set("content-encoding", encoding);
          request = { ...init, headers, body: new Uint8Array(compressed) };
          trace.encoding = encoding;
          trace.requestBytes = compressed.byteLength;
        }
      }
      const response = await original(input, request);
      // A 415 retires the capability before the normal scheduler decides whether
      // a plain attempt is allowed. Never replay here or on ambiguous failures.
      if (trace.encoding && response.status === 415) {
        this.remember(key, undefined);
      } else if (response.ok && !response.redirected && response.headers.has("accept-encoding") &&
          (!current || current.encoding) && this.capabilities.get(key) === known) {
        this.remember(key, acceptedEncoding(response.headers.get("accept-encoding")));
      }
      return response;
    } };
  }

  private remember(key: string, encoding: Encoding | undefined) {
    if (this.capabilities.size >= 128) this.capabilities.delete(this.capabilities.keys().next().value!);
    this.capabilities.set(key, { encoding, expires: Date.now() + CAPABILITY_TTL_MS });
  }
}
