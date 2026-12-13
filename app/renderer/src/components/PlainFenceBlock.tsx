import { memo, useMemo } from "react";
import { uiText, useUiLocale } from "../lib/i18n";
import "./plain-fence-block.css";

type Tone = "key" | "string" | "value" | "punctuation";
type Token = {raw:string; tone?:Tone};
const lexer = /("(?:[^"\\]|\\.)*")(?=[\x20\t\r\n]*:)|("(?:[^"\\]|\\.)*")|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)|([{}[\],:])|([\x20\t\r\n]+)/g;

function present(text:string):Token[]|undefined {
  if(text.length>65536 || !/^[\x20\t\r\n]*[{\[]/.test(text))return undefined;
  try{ JSON.parse(text); }catch{ return undefined; }
  const parts:Token[]=[];
  for(const hit of text.matchAll(lexer)){
    if(parts.length>=1600)return undefined;
    const tone:Tone|undefined=hit[1]?"key":hit[2]?"string":hit[3]?"value":hit[4]?"punctuation":undefined;
    parts.push({raw:hit[0],tone});
  }
  // Only whitespace may change: do not reserialize and lose numeric lexemes, escapes or duplicate keys.
  if(text.length<72 || /[\r\n]/.test(text) || text.trim()!==text || parts.length>320)return parts;
  const tokens=parts.filter(p=>p.tone), formatted:Token[]=[];
  let depth=0,breaks=0;
  for(let i=0;i<tokens.length;i++){
    const part=tokens[i]!,cur=part.raw,prev=tokens[i-1]?.raw,closes=cur==="}"||cur==="]",opened=prev==="{"||prev==="[";
    if(closes)depth--;
    if((closes&&!opened)||(!closes&&(prev===","||opened))){
      if(++breaks>24 || depth>8)return parts;
      formatted.push({raw:"\n"+"  ".repeat(depth)});
    }else if(prev===":")formatted.push({raw:" "});
    formatted.push(part);
    if(cur==="{"||cur==="[")depth++;
  }
  return formatted;
}

export const PlainFenceBlock=memo(function PlainFenceBlock({text,copied,onCopy,streaming=false}:{text:string;copied:boolean;onCopy:()=>void;streaming?:boolean}) {
  useUiLocale();
  const tokens=useMemo(()=>streaming?undefined:present(text),[text,streaming]);
  const label=uiText(copied?"common.copied":"common.copy");
  return <div className="plain-fence not-prose" data-variant={tokens?"json":"text"}>
    <div className="plain-fence-header"><span className="plain-fence-label">{tokens?"JSON":uiText("chat.fence.plainText")}</span>
      <button type="button" className="plain-fence-copy" aria-label={label} title={label} data-copied={copied||undefined} onClick={onCopy}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
          {copied?<path d="m3.2 8.2 3.1 3.1 6.5-6.6"/>:<><rect x="5.6" y="5.6" width="7.9" height="7.9" rx="1.6"/><path d="M9.9 4V3.8c0-.8-.6-1.4-1.4-1.4H3.8c-.8 0-1.4.6-1.4 1.4v4.7c0 .8.6 1.4 1.4 1.4H4"/></>}
        </svg>
      </button></div>
    <pre className="plain-fence-body" dir={tokens?"ltr":"auto"}><code>{tokens?tokens.map((p,i)=>p.tone?<span key={i} className={"plain-fence-"+p.tone}>{p.raw}</span>:p.raw):text}</code></pre>
  </div>;
});
