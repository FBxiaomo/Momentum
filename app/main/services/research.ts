import type { WebSearchOutcome } from "./web-search-providers";

export async function collectResearch(input: unknown, search: (query: string) => Promise<WebSearchOutcome>,
  signal?: AbortSignal, progress?: (message: string) => void) {
  if (!Array.isArray(input) || input.length > 5 || input.some(q => typeof q !== "string" || q.length > 300))
    throw Error("Expected 2–5 short search questions");
  const queries = [...new Set(input.map(q => q.trim()).filter(Boolean))];
  if (queries.length < 2) throw Error("Provide at least two distinct questions");
  const sources = new Map<string, { id: number; url: string; title: string; snippet: string; date?: string }>();
  const rounds = [];
  for (const query of queries) {
    signal?.throwIfAborted();
    progress?.(`[${rounds.length + 1}/${queries.length}] ${query}`);
    const result = await search(query);
    signal?.throwIfAborted();
    if ("error" in result) { rounds.push({ query, error: result.error }); continue; }
    const ids = new Set<number>();
    const hosts = new Set<string>();
    for (const row of result.results.slice(0, 5)) {
      let url: URL;
      try { url = new URL(row.url); } catch { continue; }
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > 2048) continue;
      url.hash = "";
      for (const key of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid)/i.test(key)) url.searchParams.delete(key);
      if (!sources.has(url.href)) sources.set(url.href, { id: sources.size + 1, title: row.title.slice(0, 200),
        snippet: row.snippet.slice(0, 600), url: url.href, date: row.publishedAt });
      ids.add(sources.get(url.href)!.id);
      hosts.add(url.hostname.replace(/^www\./, ""));
    }
    rounds.push({ query, citations: [...ids], domains: hosts.size, needsMoreSources: hosts.size < 2 });
  }
  return { rounds, sources: [...sources.values()] };
}
