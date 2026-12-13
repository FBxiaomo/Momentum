import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QUOTE_LIMIT, excerpt, readMlinQuote, withMlinQuote } from "./mlin-quote";
import { MlinIdentity } from "./cats/CatVisual";
import { MemoChatMessage } from "../ChatPanel";
import type { StreamEntry } from "../StreamPanel";
describe("Mlin replies", () => {
  const q={sid:"this",role:"ai",text:"line 1\n\nline 2"} as const;
  it("bounds snippets by Unicode characters, not surrogate halves",()=>{
    const over="🐈".repeat(QUOTE_LIMIT+50);
    expect([...excerpt(over)]).toHaveLength(480); expect(excerpt(over)).toBe("🐈".repeat(479)+"…");
  });
  it("keeps multiline quotes separate from the user's exact draft",()=>{
    const text="My reply\n\nsecond paragraph";
    expect(readMlinQuote(withMlinQuote(text,q,"this"))).toEqual({role:"ai",snippet:q.text,body:text});
  });
  it("never consumes a quote from a different chat and leaves ordinary text alone",()=>{
    expect(withMlinQuote("other",q,"different")).toBe("other");
    expect(withMlinQuote("plain",undefined,"this")).toBe("plain");
    expect(readMlinQuote("> ordinary markdown")).toBeUndefined();
  });
  it("attachment-only replies retain the quote after the existing sender trims whitespace",()=>{
    const encoded=withMlinQuote("",{...q,role:"user"},"this").trim();
    expect(readMlinQuote(encoded)).toEqual({role:"user",snippet:q.text,body:""});
  });
  it("only Mlin removes the final bubble footer while retaining the actual answer",()=>{
    const entries:StreamEntry[]=[{kind:"text",text:"Visible product answer",phase:"final_answer",timestamp:1}];
    const view=<MemoChatMessage msg={{role:"ai",id:7,timestamp:1,entryId:"saved",stopReason:"stop",durationMs:1800,usage:{inputTokens:32,outputTokens:4},entries}} streaming={false} busy={false} sid="this" conclusions={entries} userBubble={()=> <div/>} onPin={vi.fn()} onRegenerate={vi.fn()} onContextMenu={vi.fn()} onFork={vi.fn()}/>;
    const ordinary=renderToStaticMarkup(view);
    const personal=renderToStaticMarkup(<MlinIdentity.Provider value="Mlin">{view}</MlinIdentity.Provider>);
    expect(ordinary).toContain("msg-output-meta"); expect(ordinary).toContain("bubble-actions");
    expect(personal).toContain("Visible product answer"); expect(personal).not.toMatch(/msg-output-meta|bubble-actions|msg-with-output-meta/);
  });
});
