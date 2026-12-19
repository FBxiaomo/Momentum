export interface ContextComposition {
  rules: number;
  conversation: number;
  toolResults: number;
  memory: number;
  summary: number;
  images: number;
}

/** Numeric snapshot only. Never retain request bodies, auth, URLs or file paths. */
export interface ContextProjectionStats {
  foldedImages: number;
  foldedToolResults: number;
  toolBytesSaved: number;
}

export interface LastModelRequest extends ContextProjectionStats {
  route?: "direct" | "proxy" | "custom";
  localEndpoint?: boolean;
  httpStatus?: number;
  lastGatewayStatus?: number;
  interrupted?: boolean;
  firstOutputMs?: number;
  requestEncoding?: "gzip" | "zstd";
  requestBytes?: number;
  uploadMs?: number;
  waitForHeadersMs?: number;
}
