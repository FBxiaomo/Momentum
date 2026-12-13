import { beforeEach, describe, expect, it, vi } from "vitest";
import { prepareMlinTask, splitMlinMessage } from "./mlin-project-task";
vi.mock("./i18n",()=>({uiText:(s:string)=>s}));
const item={id:7,createdAt:10,source:"mlin",title:"Review layout",note:"Check mobile"};
const read=vi.fn(),save=vi.fn(),list=vi.fn(),rows=vi.fn(),sessions=vi.fn();
const api={project:{list},todos:{list:rows},composerDrafts:{read,save},conv:{list:sessions}} as unknown as Parameters<typeof prepareMlinTask>[0];
const kv=new Map<string,string>(); const store={getItem:(k:string)=>kv.get(k)??null,setItem:(k:string,v:string)=>{kv.set(k,v);}};
const open=()=>prepareMlinTask(api,store,"p",7,10);
beforeEach(()=>{vi.resetAllMocks();kv.clear();list.mockResolvedValue([{id:"p",exists:true,name:"Test",path:"/p"}]);rows.mockResolvedValue({ok:true,data:{todos:[item]}});read.mockResolvedValue("");save.mockResolvedValue(undefined);});
describe("project handoff",()=>{
 it("preserves long selected messages for explicit manual shortening instead of silently cutting them",()=>{const s="x".repeat(5300);const v=splitMlinMessage(s);expect(v.title.length).toBe(200);expect(v.title+v.note).toBe(s);expect(splitMlinMessage("Change UI\nOnly sidebar")).toEqual({title:"Change UI",note:"Only sidebar"});});
 it("seeds only the manually entered details in a dedicated project draft; does not run an agent",async()=>{const r=await open();expect(save).toHaveBeenCalledWith("project:"+r.scope,"Review layout\n\nCheck mobile");expect(r.sid).toBeUndefined();expect(sessions).not.toHaveBeenCalled();});
 it("never overwrites a draft including one intentionally cleared after review",async()=>{read.mockResolvedValueOnce("user revised this");await open();await open();expect(save).not.toHaveBeenCalled();expect(read).toHaveBeenCalledTimes(1);});
 it("reuses the linked session only from the chosen project",async()=>{const r=await open();store.setItem(r.scope+":session","s");sessions.mockResolvedValue([{sessionId:"s"}]);expect((await open()).sid).toBe("s");expect(sessions).toHaveBeenCalledWith("/p");sessions.mockResolvedValue([]);await expect(open()).rejects.toThrow("sessionMissing");});
 it.each([{...item,source:null},{...item,createdAt:11}])("rejects unrelated or recycled IDs",async value=>{rows.mockResolvedValue({ok:true,data:{todos:[value]}});await expect(open()).rejects.toThrow("missing");expect(save).not.toHaveBeenCalled();});
 it("refuses a missing registered project",async()=>{list.mockResolvedValue([]);await expect(open()).rejects.toThrow("missing");expect(rows).not.toHaveBeenCalled();});
 it("does not mark a draft prepared when persistence fails",async()=>{save.mockRejectedValue(Error("unavailable"));await expect(open()).rejects.toThrow("unavailable");expect(kv.size).toBe(0);});
});