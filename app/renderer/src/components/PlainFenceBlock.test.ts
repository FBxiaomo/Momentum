// @vitest-environment happy-dom
import {act,createElement} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,expect,it,vi} from "vitest";
import {PlainFenceBlock} from "./PlainFenceBlock";

let host:HTMLDivElement, root:Root;
beforeEach(()=>{ vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true); host=document.createElement("div");document.body.append(host);root=createRoot(host); });
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();});
const render=async(text:string, streaming=false, onCopy=()=>{},copied=false)=>{
  await act(async()=>root.render(createElement(PlainFenceBlock,{text,streaming,onCopy,copied})));
};
const body=()=>host.querySelector(".plain-fence-body")!;
const variant=()=>host.querySelector(".plain-fence")?.getAttribute("data-variant");
describe("plain conversation fences",()=>{
  it("preserves CJK/RTL, intentional whitespace and literal markup without creating links or actions",async()=>{
    const text="\n中文 مرحبا\r\n  <img src=x onerror=alert(1)> https://example.invalid  \n";
    await render(text);
    expect(variant()).toBe("text");expect(body().textContent).toBe(text);expect(body().getAttribute("dir")).toBe("auto");
    expect(body().querySelector("img,script,a,button")).toBeNull();
  });
  it("highlights valid complete objects and arrays but not scalars or incomplete data",async()=>{
    for(const value of ['{"x":"[literal]","ok":true}',"[1,null]"]){await render(value);expect(variant()).toBe("json");expect(body().textContent).toBe(value);}
    for(const value of ['{"x":}','{"x":2','[1,]',"99",'"text"','{"x":2} trailing']){await render(value);expect(variant()).toBe("text");expect(body().textContent).toBe(value);}
  });
  it("waits until a streaming fence closes, even when the current prefix already parses",async()=>{
    await render('{"x":1}',true);expect(variant()).toBe("text");await render('{"x":1}');expect(variant()).toBe("json");
  });
  it("retains duplicates, precise numeric spellings and string escapes; copy receives the original",async()=>{
    const original='{"dup":900719925474099312345678,"dup":-0.10e+08,"content":"a  b,[]:{}", "escaped":"\\u0061\\n"}';
    const copied:string[]=[];await render(original,false,()=>{copied.push(original);});
    const shown=body().textContent!;
    expect(shown).toContain("\n");expect(shown.match(/"dup"/g)).toHaveLength(2);
    for(const raw of ["900719925474099312345678","-0.10e+08",'"a  b,[]:{}"','"\\u0061\\n"'])expect(shown).toContain(raw);
    const button=host.querySelector<HTMLButtonElement>(".plain-fence-copy")!;
    expect(button.type).toBe("button");expect(button.getAttribute("aria-label")).toBeTruthy();await act(async()=>button.click());
    expect(copied).toEqual([original]);await render(original,false,()=>{},true);expect(button.dataset.copied).toBe("true");
  });
  it("does not reindent already-formatted JSON",async()=>{
    const src='\r\n  {"ключ":"値",\r\n     "b":[1,2]}\r\n';await render(src);
    expect(variant()).toBe("json");expect(body().textContent).toBe(src);
  });
  it("keeps oversized text intact without thousands of syntax elements",async()=>{
    const src='{"a":"'+ "文".repeat(70000)+'"}';await render(src);expect(variant()).toBe("text");expect(body().textContent).toBe(src);expect(body().querySelectorAll("span")).toHaveLength(0);
  });
});
