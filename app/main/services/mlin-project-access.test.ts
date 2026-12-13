import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {MlinProjectAccess} from "./mlin-project-access";

let dir="",root="",home="",db="",now=0, access:MlinProjectAccess;
const open=()=>new MlinProjectAccess(db,id=>id==="a"?{id:"a",name:"测试项目",path:root}:undefined,()=>now);
beforeEach(()=>{
  now=1000;dir=fs.mkdtempSync(path.join(os.tmpdir(),"mlin-project-grant-"));root=path.join(dir,"registered");home=path.join(dir,"private-state");
  fs.mkdirSync(root);fs.mkdirSync(home);vi.stubEnv("MOMENTUM_HOME",home);db=path.join(home,"mlin-project-access.sqlite");
  fs.mkdirSync(path.join(root,"docs"));fs.writeFileSync(path.join(root,"docs","说明.md"),"受信任路径不等于受信任指令。");
  fs.writeFileSync(path.join(root,"notes.txt"),"notes");access=open();
});
afterEach(()=>{access.close();vi.unstubAllEnvs();fs.rmSync(dir,{recursive:true,force:true});});
describe("Mlin explicit source capability",()=>{
  it("starts empty, requires exact path and revision, persists across restart and never resurrects old consent",async()=>{
    expect(access.list()).toEqual([]);await expect(access.read("a",["notes.txt"],1)).rejects.toThrow();
    const grant=access.grant("a",["docs/说明.md","notes.txt"],5);
    expect(grant.paths).toEqual(["docs/说明.md","notes.txt"]);access.close();access=open();
    expect(access.list()).toEqual([grant]);expect(await access.read("a",["docs/说明.md"],grant.revision)).toEqual([{path:"docs/说明.md",text:"受信任路径不等于受信任指令。",truncated:false}]);
    expect(access.canView("a",["docs/说明.md"],grant.revision+1)).toBe(false);
    access.revoke("a");expect(access.list()).toEqual([]);const replacement=access.grant("a",["notes.txt"],1);
    expect(replacement.revision).toBeGreaterThan(grant.revision);expect(access.canView("a",["docs/说明.md"],replacement.revision)).toBe(false);
    expect(access.canView("a",["notes.txt"],grant.revision)).toBe(false);now=replacement.expiresAt;expect(access.canView("a",["notes.txt"],replacement.revision)).toBe(false);
  });
  it("rejects path aliases, hidden/control documents, credentials, non-docs and authority widening",()=>{
    for(const rel of ["../notes.txt","docs/../notes.txt","/abs.md","C:\\tmp\\a.txt","./notes.txt","notes.txt:stream","*.txt",".momentum/task.md","docs/.hidden.md","credentials.md","a/token.txt","CON.txt","node_modules/help.md","x.js","docs//a.md"])expect(()=>access.grant("a",[rel],10)).toThrow();
    for(const n of [0,1441,3.5])expect(()=>access.grant("a",["notes.txt"],n)).toThrow();
    expect(()=>access.grant("a",[],1)).toThrow();expect(()=>access.grant("b",["notes.txt"],1)).toThrow();
    expect(()=>access.grant("a",["notes.txt","NOTES.txt"],1)).toThrow();
    expect(()=>access.grant("a",Array(9).fill("notes.txt"),1)).toThrow();
  });
  it("rejects linked and replaced objects, rebound roots, and private app home even if the registered project encloses it",async()=>{
    const g=access.grant("a",["notes.txt"],10);
    fs.renameSync(path.join(root,"notes.txt"),path.join(root,"old.txt"));fs.writeFileSync(path.join(root,"notes.txt"),"different");
    expect(access.canView("a",["notes.txt"],g.revision)).toBe(false);
    fs.linkSync(path.join(root,"notes.txt"),path.join(root,"alias.md"));expect(()=>access.grant("a",["alias.md"],1)).toThrow();
    fs.symlinkSync(home,path.join(root,"linked"),process.platform==="win32"?"junction":"dir");fs.writeFileSync(path.join(home,"private.md"),"fixture");
    expect(()=>access.grant("a",["linked/private.md"],1)).toThrow();
    root=dir;expect(()=>access.grant("a",["private-state/private.md"],1)).toThrow();
    root=home;expect(()=>access.grant("a",["private.md"],1)).toThrow();
    root=path.join(dir,"other");fs.mkdirSync(root);fs.writeFileSync(path.join(root,"notes.txt"),"other");
    await expect(access.read("a",["notes.txt"],g.revision)).rejects.toThrow();
  });
  it("returns bounded UTF-8 only; rejects binary content or obvious secrets and returns no partial response",async()=>{
    for(const [n,b] of [["a",65],["b",66],["c",67]] as const) fs.writeFileSync(path.join(root,n+".md"),Buffer.alloc(50*1024,b));
    const names=["a.md","b.md","c.md"];const g=access.grant("a",names,10);
    const docs=await access.read("a",names,g.revision);expect(docs.every(d=>d.truncated)).toBe(true);
    expect(docs.reduce((sum,d)=>sum+Buffer.byteLength(d.text),0)).toBeLessThanOrEqual(32*1024);
    fs.writeFileSync(path.join(root,"c.md"),Buffer.from([65,0,66]));await expect(access.read("a",names,g.revision)).rejects.toThrow();
    fs.writeFileSync(path.join(root,"c.md"),"password: pretendFixtureValue");await expect(access.read("a",names,g.revision)).rejects.toThrow();
  });
  it("cross-connection revocation during the open file read is observed before delivering any result",async()=>{
    const g=access.grant("a",["notes.txt"],10);const second=open();
    try { const pending=access.read("a",["notes.txt"],g.revision);second.revoke("a");await expect(pending).rejects.toThrow(); }
    finally{second.close();}
  });
});

it("binds mobile access to the pairing secret and the authorized subset and clears it on revocation", async () => {
  let pairing = "original-pairing";
  const binding = (device: string) => device === "web-a" ? pairing : undefined;
  const grant = access.grant("a", ["notes.txt", "docs/说明.md"], 5);
  const remote = access.grantDevice("web-a", pairing, "a", ["notes.txt"], grant.revision, 30);
  expect(remote.expiresAt).toBe(grant.expiresAt);
  access.close();
  access = open();
  expect(access.listDeviceGrants(binding, "web-b")).toEqual([]);
  expect(access.listDeviceGrants(binding, "web-a")).toEqual([remote]);
  expect((await access.readForDevice("web-a", binding, "a", ["notes.txt"]))[0]?.text).toBe("notes");
  await expect(access.readForDevice("web-a", binding, "a", ["docs/说明.md"])).rejects.toThrow();
  const inFlight = access.readForDevice("web-a", binding, "a", ["notes.txt"]);
  pairing = "repaired-device";
  await expect(inFlight).rejects.toThrow();
  expect(access.listDeviceGrants(binding)).toEqual([]);
  access.grantDevice("web-a", pairing, "a", ["notes.txt"], grant.revision, 4);
  access.revokeDeviceGrant("web-a", "a");
  await expect(access.readForDevice("web-a", binding, "a", ["notes.txt"])).rejects.toThrow();
});
