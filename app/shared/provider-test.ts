/** 连通测试不使用凭据，模型目录通过独立请求读取。 */
export interface ModelDiscoveryInput {
  baseUrl: string;
  apiKey: string;
  apiType: string;
}
export type ModelDiscoveryResult =
  | { models: import("./platform-presets").ExtraModelCapability[] }
  | { error: "url" | "key" | "unsupported" | "network" | "large" };

/** 连通结果 */
export interface ProviderReachability {
  ok: boolean;
  /** Route actually selected by the main-process fetch wrapper, when known. */
  route?: "direct" | "proxy";
  /** 通过时 = HTTP 状态 + 耗时；失败时 = 用户可读原因 */
  detail: string;
  /** 有 HTTP 响应时的状态码（网络层失败无值） */
  httpStatus?: number;
  /** 请求耗时 ms */
  ms: number;
}

export interface ProviderTestResult {
  reachability: ProviderReachability;
}
