import { describe,it,expect } from "vitest";
import {workHumanActionFixture} from "./work-human-action.test.fixture";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkProgress, WorkQuestions, WorkHumanAction } from "./WorkProgress";
import { uiText } from "../lib/i18n";
import { workSteps, workContentParts, legacyWorkFinals, workAskResults, workFinal, workLivePhase, workPhase, workSettled } from "./work-chat-presentation";
import { hasStreamingText } from "./chat-message-presentation";
import type { ChatMessage } from "./chat-utils";
import type { StreamEntry } from "./StreamPanel";
const ai=(entries:StreamEntry[],more:Partial<ChatMessage>={}):ChatMessage=>({id:1,role:"ai",timestamp:10,entries,...more});
const answer:StreamEntry={kind:"text",phase:"final_answer",text:"Result: \`code\` and **markdown**",timestamp:10};
const tool:StreamEntry={kind:"tool_use",id:"t",name:"bash",input:{command:"PRIVATE_COMMAND"},timestamp:10,collapsed:false};
const note:StreamEntry={kind:"text",phase:"commentary",text:"Reviewing the files",timestamp:10};
const ordinary:StreamEntry={kind:"text",text:"Plain final",timestamp:10};
describe("Work chat projection",()=>{
  it("keeps failed Work steps closed and omits raw input and output", () => {
    const activities = workSteps([tool, {kind:"tool_result", toolUseId:"t", content:"PRIVATE_OUTPUT", isError:true, timestamp:11}]);
    const html = renderToStaticMarkup(<WorkProgress phase="error" activities={activities}/>);
    expect(html).toContain('data-step-state="failed"');
    expect(html).toContain("<summary");
    expect(html).not.toMatch(/<details[^>]* open|PRIVATE_/);
    // 单步失败才是整行失败态，不能走多步的计数口径
    expect(html).not.toContain("data-group-verdict");
  });
  it("counts a partial failure instead of declaring the whole process failed", () => {
    const call = (id:string, name:string, input:Record<string,unknown>):StreamEntry => ({kind:"tool_use", id, name, input, timestamp:1, collapsed:false});
    const done = (toolUseId:string, isError = false):StreamEntry => ({kind:"tool_result", toolUseId, content:"PRIVATE_OUTPUT", isError, timestamp:2});
    const entries:StreamEntry[] = [
      call("a", "bash", {command:"PRIVATE_COMMAND"}), done("a"),
      call("b", "read", {path:"PRIVATE_PATH/notes.md"}), done("b"),
      call("c", "bash", {command:"PRIVATE_COMMAND"}), done("c", true),
      call("d", "bash", {command:"PRIVATE_COMMAND"}),
    ];
    const activities = workSteps(entries);
    const html = renderToStaticMarkup(<WorkProgress phase="error" activities={activities}/>);
    const summary = /<summary[^>]*>([\s\S]*?)<\/summary>/.exec(html)?.[1] ?? "";
    expect(activities).toHaveLength(4);
    expect(html).toContain('data-group-verdict="partial"');
    expect(summary).toContain("work-step-failed");
    expect(summary).toContain(uiText("workChat.stepFailed", { count: 1 }));
    expect(summary).toContain(uiText("workChat.stepUnfinished", { count: 1 }));
    // 组标题不再替整组下失败判语（整行失败态的写法是 work-step-state 里直接写「失败」）
    expect(summary).not.toContain(`work-step-state">${uiText("ui.ChatBlocks.failed")}<`);
    expect(html).not.toMatch(/PRIVATE/);
  });
  it("lets only answer entries enter the final Markdown renderer",()=>{
    expect(workFinal([tool,note,answer],[tool,note])).toEqual([answer]);
    expect(workFinal([tool,note,ordinary],[tool,note,ordinary])).toEqual([ordinary]);
    expect(workFinal([tool,note,ordinary],undefined)).toEqual([]);
  });
  it("shows the terminal plaintext of an old settled turn but not an intermediate note or a live draft",()=>{
    const rows=[ai([ordinary]),ai([tool])]; expect(legacyWorkFinals(rows,false).size).toBe(0);
    expect(legacyWorkFinals([ai([ordinary])],true).size).toBe(0);
    expect(legacyWorkFinals([ai([ordinary])],false).get(0)).toEqual([ordinary]);
    expect(legacyWorkFinals([ai([ordinary],{stopReason:"aborted"})],false).size).toBe(0);
  });
  it("keeps prose, commentary and final answers in order around tools, including untagged streams",()=>{
    const thinking:StreamEntry={kind:"thinking",text:"private reasoning",timestamp:10};
    const output:StreamEntry={kind:"tool_result",toolUseId:"t",content:"PRIVATE_OUTPUT",timestamp:12,isError:false};
    const parts=workContentParts([thinking,note,tool,ordinary,output,answer]);
    expect(parts.map(p=>p.kind)).toEqual(["process","text","process","text"]);
    expect(parts[1]?.entries).toEqual([note]);
    expect(parts[2]?.entries).toEqual([tool,output]);
    expect(parts[3]?.entries).toEqual([ordinary,answer]);
    for(const entries of [[thinking,ordinary],[note,ordinary],[tool,note],[tool,answer]]) {
      expect(hasStreamingText(ai(entries,{streaming:true}))).toBe(true);
    }
    expect(hasStreamingText(ai([ordinary]))).toBe(false);
    expect(hasStreamingText(ai([ordinary,tool],{streaming:true}))).toBe(false);
    expect(hasStreamingText(ai([thinking],{streaming:true}))).toBe(false);
  });
  it("shows a file name and tool outcomes without retaining source paths, commands or output",()=>{
    const read:StreamEntry={...tool,name:"read",input:{path:"PRIVATE_PATH/report.md"}};
    const result:StreamEntry={kind:"tool_result",toolUseId:"t",content:"PRIVATE_OUTPUT",timestamp:12,isError:false};
    const steps=workSteps([read,result, {...tool,id:"cmd"}],true);
    expect(steps[0]).toMatchObject({target:"report.md",state:"done"});
    expect(steps[1]).toMatchObject({state:"running"});
    expect(JSON.stringify(steps)).not.toContain("PRIVATE");
    expect(workSteps([tool],false,true)[0]?.state).toBe("cancelled");
  });
  it("lets visible reply text replace the waiting line without swallowing real status changes",()=>{
    expect(workLivePhase([],true,false,undefined,true)).toBeUndefined();
    expect(workLivePhase([{id:"request",phase:"text",seq:1}],true,false,undefined,true)).toBeUndefined();
    expect(workLivePhase([{id:"tool:a",seq:1}],true,false,undefined,true)).toBe("acting");
    expect(workLivePhase([{id:"dialog",seq:1}],true,false,undefined,true)).toBe("waiting");
    expect(workLivePhase([{id:"stopping",seq:1}],true,false,undefined,true)).toBe("stopping");
  });
  it("does not infer success from an absent run",()=>{
    expect(workSettled(ai([]))).toBeUndefined();expect(workPhase([],false,false)).toBeUndefined();
    expect(workSettled(ai([],{turnOutcome:"cancelled"}))).toBe("stopped");
    expect(workSettled(ai([],{turnOutcome:"failed"}))).toBe("error");
  });
  it("summarizes live state without raw text, command arguments, buttons or expansion",()=>{
    const raw={id:"tool:PRIVATE_PATH",seq:2,text:"PRIVATE_COMMAND",tool:{name:"bash",args:"PRIVATE_ARG"}};
    const phase=workPhase([raw],true,false)!;expect(phase).toBe("acting");
    // Extra process fields cannot accidentally bring disclosure, raw tool labels or tooltips back.
    const legacyProps={phase,steps:[{key:"a",kind:"tool",name:"PRIVATE_TOOL",state:"running"}]};
    const markup=renderToStaticMarkup(<WorkProgress live {...legacyProps}/>);
    expect(markup).not.toMatch(/PRIVATE|button|details|title=|aria-expanded/);
    expect(workPhase([raw],true,true)).toBe("waiting");
    expect(workPhase([{id:"request",phase:"text",seq:2}],true,false)).toBe("replying");
    expect(workPhase([],true,false)).toBe("thinking");
  });
  it("preserves only original structured questions and the matching answer, never unrelated tool results",()=>{
    const ask:StreamEntry={kind:"tool_use",id:"q",name:"ask_user",timestamp:1,collapsed:false,input:{private:"PRIVATE",questions:[{id:"x",question:"Use blue?",options:[{value:"b",label:"Blue"}]}]}};
    const result:StreamEntry={kind:"tool_result",toolUseId:"q",name:"ask_user",timestamp:2,isError:false,content:"Use blue?\nBlue(b)"};
    const unrelated:StreamEntry={...result,toolUseId:"t",name:"bash",content:"PRIVATE"};
    const msg=ai([tool,ask,result,unrelated]);
    const html=renderToStaticMarkup(<WorkQuestions entries={msg.entries} results={workAskResults([msg])}/>);
    expect(html).toContain("Use blue?");expect(html).toContain("Blue(b)");expect(html).not.toMatch(/PRIVATE|<pre|details/);
  });
  it("uses quiet text rather than a success badge for a status-only completion",()=>{
    const end=renderToStaticMarkup(<WorkProgress phase="done"/>);
    expect(end).toContain('data-work-phase="done"');expect(end).not.toMatch(/work-chat-progress-dot|<svg|<details/);
    for(const phase of ["waiting","acting","replying","stopping","stopped","error"] as const){
      const status=renderToStaticMarkup(<WorkProgress phase={phase} live/>);
      expect(status).toContain('role="status"');expect(status).not.toMatch(/work-chat-progress-dot|<svg|⏺/);
    }
  });
  it("sweeps the thinking text without a dot or animation classes on review and completed states",()=>{
    const thinking=renderToStaticMarkup(<WorkProgress phase="thinking" live/>);
    expect(thinking).toContain("status-text-sweep");expect(thinking).toContain('role="status"');
    expect(thinking).not.toContain("work-chat-progress-dot");
    expect(renderToStaticMarkup(<WorkProgress phase="waiting"/>)).not.toContain("status-text-sweep");
    expect(renderToStaticMarkup(<WorkProgress phase="done"/>)).not.toContain("status-text-sweep");
  });
  it("keeps only one waiting/settled status without hiding an unrepresented transition",()=>{
    expect(workLivePhase([{id:"dialog",seq:3}],true,true)).toBeUndefined();
    expect(workLivePhase([{id:"dialog",seq:3}],true,false)).toBe("waiting");
    const done=[{id:"outcome",phase:"completed",seq:4}];
    expect(workLivePhase(done,false,false,"done")).toBeUndefined();
    expect(workLivePhase(done,false,false,"error")).toBeUndefined();
    expect(workLivePhase(done,false,false,"stopped")).toBeUndefined();
    expect(workLivePhase(done,false,false)).toBe("done");
    expect(workLivePhase([...done,{id:"request",phase:"text",seq:5}],true,false)).toBe("replying");
    expect(workLivePhase([{id:"outcome",phase:"cancelled",seq:4}],false,false)).toBe("stopped");
    expect(workLivePhase([{id:"error",seq:4}],false,false)).toBe("error");
  });
  it("presents only the active structured action, never an action derived from arbitrary logs",()=>{
    const raw = workHumanActionFixture;
    const live=renderToStaticMarkup(<WorkHumanAction active text={raw}/>);
    expect(live).toContain('href="https://example.test/confirm"');expect(live).not.toMatch(/PRIVATE_COMMAND|<details|workChat\./);
    const historical=renderToStaticMarkup(<WorkHumanAction text={raw}/>);expect(historical).not.toMatch(/href=|button|details|PRIVATE_COMMAND|workChat\./);
    const invalid=renderToStaticMarkup(<WorkHumanAction active text={"echo https://example.test/confirm"}/>);expect(invalid).not.toContain("href=");expect(invalid).toContain("Code");
  });
});
