import os from "node:os";
import path from "node:path";
import { afterEach,describe,expect,it,vi } from "vitest";
import { AgentPermissionService, type CanUseToolOptions } from "./agent-permission-service";
import { privateMlinControlPaths, protectedCredentialPaths, protectedPersistencePaths } from "./access-policy";
vi.mock("../session-cache",()=>({readCache:()=>({permissionMode:"full"})}));
vi.mock("../sandbox/manager",()=>({ensureSandbox:async()=>({ok:true}),isSandboxBypassed:()=>false,isSandboxBypassedForMode:(m:string)=>m==="full"}));
afterEach(()=>vi.unstubAllEnvs());
it("keeps local Squad messages and SQLite sidecars outside project tools", async () => {
  const home = path.join(os.tmpdir(), "squad-policy-fixture");
  vi.stubEnv("MOMENTUM_HOME", home);
  const directory = path.join(home, "squad");
  const check = new AgentPermissionService().createCanUseTool("fixture", home);
  const options = { signal: new AbortController().signal, toolUseID: "fixture" } as CanUseToolOptions;
  expect(protectedCredentialPaths()).toContain(directory);
  expect(protectedPersistencePaths(home)).toContain(directory);
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = path.join(directory, "local.sqlite" + suffix);
    expect((await check("Read", { file_path: file }, options)).behavior).toBe("deny");
    expect((await check("Write", { file_path: file, content: "x" }, options)).behavior).toBe("deny");
    expect((await check("bash", { command: 'cat "' + file.replaceAll("\\", "/") + '"' }, options)).behavior).toBe("deny");
  }
});
describe("Mlin private control files",()=>{
  it("denies direct access to private schedule data, its SQLite sidecars and config staging even under full project permissions",async()=>{
    const fixture=path.join(os.tmpdir(),"mlin-nonexistent-policy-fixture");
    vi.stubEnv("MOMENTUM_HOME",fixture);
    const check=new AgentPermissionService().createCanUseTool("fixture",fixture);
    const opts={signal:new AbortController().signal,toolUseID:"fixture"} as CanUseToolOptions;
    const files=privateMlinControlPaths();
    expect(files.map(x=>path.basename(x))).toEqual(["mlin-config.json","mlin-config.json."+process.pid+".tmp","mlin-managed-runtime.sqlite","mlin-managed-runtime.sqlite-wal","mlin-managed-runtime.sqlite-shm","mlin-managed-runtime.sqlite-journal","mlin-local-runtime.sqlite","mlin-local-runtime.sqlite-wal","mlin-local-runtime.sqlite-shm","mlin-local-runtime.sqlite-journal","mlin-project-access.sqlite","mlin-project-access.sqlite-wal","mlin-project-access.sqlite-shm","mlin-project-access.sqlite-journal","mlin-capabilities.sqlite","mlin-capabilities.sqlite-wal","mlin-capabilities.sqlite-shm","mlin-capabilities.sqlite-journal","mlin-coordination.sqlite","mlin-coordination.sqlite-wal","mlin-coordination.sqlite-shm","mlin-coordination.sqlite-journal"]);
    for(const file of files){
      expect(protectedCredentialPaths()).toContain(file);expect(protectedPersistencePaths(fixture)).toContain(file);
      expect((await check("Read",{file_path:file},opts)).behavior).toBe("deny");
      expect((await check("Write",{file_path:file,content:"fixture"},opts)).behavior).toBe("deny");
      expect((await check("bash",{command:'cat "'+file.replaceAll("\\","/")+'"'},opts)).behavior).toBe("deny");
    }
    expect((await check("Read",{file_path:path.join(fixture,"project-notes.md")},opts)).behavior).toBe("allow");
  });
});
