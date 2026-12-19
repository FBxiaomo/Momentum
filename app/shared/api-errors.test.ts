import { describe, expect, it } from "vitest";
import { classifyApiError, describeRequestFailure, normalizeApiError } from "./api-errors";

describe("request stage feedback", () => {
  const sample = { localEndpoint: true, foldedImages: 0, foldedToolResults: 0, toolBytesSaved: 0 };
  it("identifies a gateway response even when its body reports a DNS or socket failure", () => {
    const local = describeRequestFailure("getaddrinfo ENOTFOUND", { ...sample, httpStatus: 502 });
    expect(classifyApiError(local)).toMatchObject({ code: "service_unavailable", message: expect.stringContaining("本机服务") });
    const remote = describeRequestFailure("ECONNRESET", { ...sample, localEndpoint: false, httpStatus: 504 });
    expect(classifyApiError(remote)).toMatchObject({ code: "service_unavailable", message: expect.stringContaining("服务端") });
    expect(describeRequestFailure("getaddrinfo ENOTFOUND", sample)).toBe("getaddrinfo ENOTFOUND");
  });
  it("distinguishes partial output without masking actionable errors or user cancellation", () => {
    const stream = { ...sample, httpStatus: 200, interrupted: true };
    const upstream = "trae: sse transport error: terminated";
    expect(classifyApiError(describeRequestFailure(upstream, stream))).toMatchObject({
      code: "network", message: "本机中转报告上游回复中断", hint: expect.stringContaining("未自动重发"),
    });
    expect(describeRequestFailure(upstream, { ...stream, localEndpoint: false })).not.toContain("本机中转");
    expect(describeRequestFailure(upstream, { ...stream, interrupted: false })).toBe(upstream);
    for (const error of ["sse transport error: terminated", "unknown error", "Error: Unknown", "ECONNRESET"]) {
      expect(classifyApiError(describeRequestFailure(error, stream))).toMatchObject({
        code: "network", message: expect.stringContaining("部分输出"), hint: expect.stringContaining("未自动重发"),
      });
    }
    for (const error of ["401 Unauthorized", "quota exceeded", "429", "413", "context length", "Aborted", "invalid schema"]) {
      expect(describeRequestFailure(error, stream)).toBe(error);
    }
  });
});

describe("中止错误跨主进程归一化后仍可识别", () => {
  it("AbortError 经主进程改为中文后，渲染层仍识别为主动停止", () => {
    const fromMain = normalizeApiError(new Error("AbortError: operation was aborted"));
    expect(fromMain).toBe("已停止");
    expect(classifyApiError(fromMain)).toMatchObject({ message: "已停止", tone: "warn" });
  });
});

describe("请求体超限", () => {
  it("网关与 SDK 的 413 错误都标出整理图片动作", () => {
    for (const raw of ["413 Payload Too Large", "failed to buffer the request body", "request_too_large"]) {
      const main = normalizeApiError(new Error(raw));
      expect(classifyApiError(main).kind).toBe("request_too_large");
    }
  });
});

it("keeps local admission timeouts separate from provider failures", () => {
  expect(classifyApiError("本地排队超时，尚未发送请求")).toMatchObject({ code: "local_queue", tone: "warn" });
});
