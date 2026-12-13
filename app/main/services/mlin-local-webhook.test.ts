import { MlinCapabilityRuntime } from "./mlin-capability-runtime";
import { request } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { MlinLocalWebhook, type MlinWebhookAccess } from "./mlin-local-webhook";

function post(access:MlinWebhookAccess, body:string, options:{method?:string;path?:string;headers?:Record<string,string>} = {}) {
  const target=new URL(access.url);
  return new Promise<number>((resolve,reject)=>{
    const req=request({hostname:target.hostname,port:target.port,path:options.path ?? target.pathname,method:options.method??"POST",
      headers:{"Content-Type":"application/json","Authorization":"Bearer "+access.token,...options.headers},agent:false},res=>{
      res.resume(); res.once("end",()=>resolve(res.statusCode??0));
    });
    req.setTimeout(3000,()=>req.destroy(new Error("Fixture timeout"))); req.on("error",reject); req.end(body);
  });
}
const body=JSON.stringify({kind:"check",eventId:"local-test-1"});
describe("opt-in Mlin local webhook receiver",()=>{
  it("registers only the fixed event shape and returns the persistence callback's actual outcome",async()=>{
    const seen=new Set<string>();
    const receive=vi.fn((e:{id:string;label:string})=>{if(seen.has(e.id))return false;seen.add(e.id);return true;});
    const server=new MlinLocalWebhook(receive);
    expect(server.status()).toBeNull();
    try{
      const a=await server.start();expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
      expect(a.token).toMatch(/^[a-f0-9]{64}$/);
      const second=await server.start();expect(second).toEqual(a);second.token="modified copy";
      expect(server.status()?.token).toBe(a.token);
      expect(await post(a,body)).toBe(202);expect(await post(a,body)).toBe(409);
      expect([...seen]).toEqual(["local-test-1"]);expect(receive.mock.calls[0][0]).toEqual({id:"local-test-1",label:"本机 webhook 检查"});
    }finally{await server.stop();}
    expect(server.status()).toBeNull();
  });

  it("refuses missing authority, unexpected origin, wrong endpoint, media type, oversize and unknown fields before callback",async()=>{
    const receive=vi.fn(()=>true),server=new MlinLocalWebhook(receive);
    try {
      const a=await server.start();
      expect(await post(a,body,{headers:{Authorization:""}})).toBe(401);
      expect(await post(a,body,{headers:{Host:"localhost"}})).toBe(403);
      expect(await post(a,body,{headers:{Origin:"http://localhost"}})).toBe(403);
      expect(await post(a,body,{path:"/not-an-event"})).toBe(404);
      expect(await post(a,"",{method:"GET"})).toBe(405);
      expect(await post(a,body,{headers:{"Content-Type":"text/plain"}})).toBe(415);
      expect(await post(a,"x".repeat(1200))).toBe(413);
      for (const invalid of ['not JSON','null',JSON.stringify({kind:"other",eventId:"t"}),JSON.stringify({kind:"check",eventId:"t",message:"extra"}),'{"kind":"other","kind":"check","eventId":"t"}',JSON.stringify({kind:"check",eventId:"a/b"})]) {
        expect(await post(a,invalid)).toBe(400);
      }
      expect(receive).not.toHaveBeenCalled();
    }finally{await server.stop();}
  });

  it("rotates credentials on each new listener and does not report a failed persistence write as accepted",async()=>{
    const server=new MlinLocalWebhook(()=>{throw Error("fixture unavailable");});
    const a=await server.start();await server.stop();
    await expect(post(a,body)).rejects.toThrow();
    try {const b=await server.start(); expect(a.token).not.toBe(b.token);
      expect(await post({...b,token:a.token},body)).toBe(401);expect(await post(b,body)).toBe(503);
    }finally{await server.stop();}
  });

  it("closing during startup cannot leave an accepting listener behind", async()=>{
    const server=new MlinLocalWebhook(()=>true);
    const first=server.start().catch(()=>null), closed=server.stop();
    await Promise.all([first,closed]);expect(server.status()).toBeNull();
    try {expect(await post(await server.start(),body)).toBe(202);}
    finally {await server.stop();}
  });
});

it("runs a configured document rule once per authenticated event and checks its grant revision", async () => {
  const path = "docs/source.md";
  let revision = 3;
  const read = vi.fn(async () => [{ path, text: "Fixture report", truncated: false }]);
  const runtime = new MlinCapabilityRuntime(":memory:", { read, canView: (_id, _paths, rev) => rev === revision });
  const server = new MlinLocalWebhook(event => runtime.enqueueEvent(event));
  runtime.start();
  try {
    runtime.saveRule({ id: "docs-ready", projectId: "sample", paths: [path], grantRevision: 3 });
    const access = await server.start();
    const event = { kind: "rule", ruleId: "docs-ready", eventId: "item-1" };
    expect(await post(access, JSON.stringify({ ...event, paths: ["other.txt"] }))).toBe(400);
    expect(await post(access, JSON.stringify({ ...event, ruleId: "unconfigured" }))).toBe(409);
    expect(await post(access, JSON.stringify(event))).toBe(202);
    expect(await post(access, JSON.stringify(event))).toBe(409);
    await vi.waitFor(() => expect(runtime.list()).toContainEqual(expect.objectContaining({
      kind: "project_read", status: "completed", sources: [{ path, text: "Fixture report", truncated: false }],
    })));
    expect(read).toHaveBeenCalledExactlyOnceWith("sample", [path], 3);
    revision++;
    expect(await post(access, JSON.stringify({ ...event, eventId: "item-2" }))).toBe(409);
    expect(runtime.list().find(job => job.kind === "project_read")).not.toHaveProperty("sources");
  } finally { await server.stop(); runtime.stop(); }
});
