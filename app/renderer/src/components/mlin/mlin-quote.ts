export const QUOTE_LIMIT = 480;
export interface MlinQuote { sid:string; role:"ai"|"user"; text:string }
export function excerpt(value:string): string {
  const chars=[...value.replace(/\r\n?/g,"\n").trim()];
  return chars.length>QUOTE_LIMIT ? chars.slice(0,QUOTE_LIMIT-1).join("")+"…" : chars.join("");
}
export function withMlinQuote(body:string, quote:MlinQuote|undefined, sid:string):string {
  if (!quote || quote.sid!==sid || !quote.text) return body;
  return (quote.role==="ai" ? "↪ Mlin" : "↪ User")+"\n"+excerpt(quote.text).split("\n").map(line=>"> "+line).join("\n")+"\n\n"+body;
}
export function readMlinQuote(text:string):{role:"ai"|"user";snippet:string;body:string}|undefined {
  const match=/^↪ (Mlin|User)\n(> [^\n]*(?:\n> [^\n]*)*)(?:\n\n([\s\S]*))?$/.exec(text);
  if (!match) return undefined;
  const snippet=match[2]!.trimEnd().split("\n").map(line=>line.slice(2)).join("\n");
  return [...snippet].length>QUOTE_LIMIT ? undefined : {role:match[1]==="Mlin"?"ai":"user",snippet,body:match[3] ?? ""};
}
