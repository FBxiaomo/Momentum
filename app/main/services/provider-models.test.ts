import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, expect, it } from "vitest";
import { discoverProviderModels } from "./provider-models";

let server: Server;
let base: string;
let redirected = false;
const input = { apiKey: "fixture-key", apiType: "openai-responses" };

beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url;
    if (path === "/redirect/models") { res.writeHead(302, { location: "/leak" }); res.end(); return; }
    if (path === "/leak") redirected = true;
    if (path === "/invalid/models") { res.end("<html>Not a catalog</html>"); return; }
    if (path?.startsWith("/claude/v1/models") && req.headers["x-api-key"] === input.apiKey && req.headers["anthropic-version"]) {
      res.end(JSON.stringify(path.endsWith("after_id=a")
        ? { data: [{ id: "a" }, { id: "b", display_name: "Beta" }] }
        : { data: [{ id: "a" }], has_more: true, last_id: "a" }));
      return;
    }
    if (path === "/v1/models" && req.headers.authorization === "Bearer " + input.apiKey) {
      res.end(JSON.stringify({ data: [null, { id: " " }, { id: "one", name: "One", context_length: 32768, max_output_tokens: 2048 },
        { id: "one" }, { id: "two" }, { id: "three", name: input.apiKey }] }));
      return;
    }
    res.writeHead(401);
    res.end(input.apiKey);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  base = "http://127.0.0.1:" + (typeof addr === "object" && addr ? addr.port : 0);
});
afterAll(() => { server.close(); });

it("normalizes endpoints, preserves reported limits, and filters invalid or duplicate rows", async () => {
  for (const endpoint of ["", "/v1/", "/v1/chat/completions", "/v1/models"]) {
    const result = await discoverProviderModels({ ...input, baseUrl: base + endpoint });
    expect(result).toEqual({ models: [
      { id: "one", name: "One", contextWindow: 32768, maxTokens: 2048 },
      { id: "two", name: "two" }, { id: "three", name: "three" },
    ] });
  }
});
it("paginates Anthropic catalogs without repeating entries", async () => {
  expect(await discoverProviderModels({ ...input, apiType: "anthropic-messages", baseUrl: base + "/claude/v1/messages" }))
    .toEqual({ models: [{ id: "a", name: "a" }, { id: "b", name: "Beta" }] });
});
it("keeps credentials out of redirects and errors", async () => {
  for (const [suffix, error] of [["/redirect", "network"], ["/invalid", "unsupported"], ["/private", "key"]]) {
    expect(await discoverProviderModels({ ...input, baseUrl: base + suffix })).toEqual({ error });
  }
  expect(redirected).toBe(false);
  expect(await discoverProviderModels({ ...input, baseUrl: "http://example.org/v1" })).toEqual({ error: "url" });
  expect(await discoverProviderModels({ ...input, apiKey: "!command", baseUrl: base })).toEqual({ error: "key" });
});
