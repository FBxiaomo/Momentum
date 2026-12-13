import { expect, it } from "vitest";
import { createChatHtmlPreview, ownsChatHtmlPreview, releaseChatHtmlPreview, serveChatHtmlPreview } from "./chat-html-preview";

it("serves a window-owned document with its own sandbox and resource policy", async () => {
  const html = "<button onclick='this.textContent=1'>0</button>";
  const url = createChatHtmlPreview(1, html);
  const response = serveChatHtmlPreview(new Request(url));
  expect(await response.text()).toBe(html);
  expect(response.headers.get("content-security-policy")).toContain("sandbox allow-scripts; default-src 'none'");
  expect(response.headers.get("content-security-policy")).not.toContain("allow-same-origin");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(ownsChatHtmlPreview(2, url)).toBe(false);
  releaseChatHtmlPreview(2, url);
  expect(serveChatHtmlPreview(new Request(url)).status).toBe(200);
  releaseChatHtmlPreview(1);
  expect(serveChatHtmlPreview(new Request(url)).status).toBe(404);
});

it("rejects oversized UTF-8 content and serves only the registered path", () => {
  expect(() => createChatHtmlPreview(1, "字".repeat(180_000))).toThrow();
  const url = createChatHtmlPreview(1, "<p>Preview</p>");
  expect(serveChatHtmlPreview(new Request(url + "/child")).status).toBe(404);
  expect(serveChatHtmlPreview(new Request(url, { method: "POST" })).status).toBe(404);
  releaseChatHtmlPreview(1, url);
});
