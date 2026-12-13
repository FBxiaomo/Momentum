import { app, ipcMain, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { z } from "zod";
import type { RemoteTerminalService } from "./remote-terminal-service";
import type { RemoteCommandEnvelope } from "../../shared/remote-protocol";
import { MlinCapabilityRuntime } from "./mlin-capability-runtime";
import { MlinLocalWebhook } from "./mlin-local-webhook";
import { MlinProjectAccess } from "./mlin-project-access";
import { isPrivateMlinCaller } from "./mlin-runtime-ipc";

interface Project { id: string; name: string; path: string }
const namespace = "mlin:capabilities:";

function projectId(input: unknown): string {
  if (typeof input !== "string" || !/^[A-Za-z0-9_.-]{1,200}$/.test(input)) throw Error("Invalid project");
  return input;
}
function sourcePaths(input: unknown): string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 8 ||
      input.some(p=>typeof p !== "string" || p.length < 1 || p.length > 250)) throw Error("Invalid source list");
  return input as string[];
}
function positiveInt(input: unknown, max: number): number {
  if (typeof input !== "number" || !Number.isSafeInteger(input) || input < 1 || input > max) throw Error("Invalid value");
  return input;
}
function requestId(input: unknown): string {
  if (typeof input !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input)) throw Error("Invalid request ID");
  return input;
}

export function registerMlinCapabilities(home: string, projects: () => Project[], remote: RemoteTerminalService) {
  const bindingFor = (deviceId: string) => remote.mlinDeviceBinding(deviceId);
  const deviceId = (input: unknown) => z.string().min(1).max(128).parse(input);
  const access = new MlinProjectAccess(path.join(home,"mlin-project-access.sqlite"),id=>projects().find(p=>p.id===id));
  const runtime = new MlinCapabilityRuntime(path.join(home,"mlin-capabilities.sqlite"),{
    read:(id,paths,revision)=>access.read(id,paths,revision),
    canView:(id,paths,revision)=>access.canView(id,paths,revision),
  });
  let closing = false;
  let started = false;
  const ensureStarted = () => {
    if (closing) throw Error("Mlin is closing");
    if (!started) { runtime.start(); started=true; }
  };
  const webhook = new MlinLocalWebhook(event=>{
    ensureStarted();
    return runtime.enqueueEvent(event);
  });
  const handle = (name: string, action: (...args: unknown[])=>unknown) => {
    ipcMain.handle(namespace+name,(event:IpcMainInvokeEvent,...args:unknown[])=>{
      if (!isPrivateMlinCaller(event)) throw Error("Private Mlin window required");
      if (closing) throw Error("Mlin is closing");
      return action(...args);
    });
  };

  handle("projects",()=>projects().filter(p=>p.path).map(({id,name})=>({id,name})));
  handle("grants",()=>access.list());
  handle("devices", () => remote.listDevices().filter(device => bindingFor(device.id)).map(({ id, name }) => ({ id, name })));
  handle("device-grants", () => access.listDeviceGrants(bindingFor));
  handle("device-grant", (device, project, paths, revision, minutes) => {
    const id = deviceId(device), binding = bindingFor(id);
    if (!binding) throw Error("Device is not paired");
    return access.grantDevice(id, binding, projectId(project), sourcePaths(paths), positiveInt(revision, Number.MAX_SAFE_INTEGER), positiveInt(minutes, 1440));
  });
  handle("device-revoke", (device, project) => access.revokeDeviceGrant(deviceId(device), projectId(project)));
  handle("login", enabled => {
    const supported = app.isPackaged && process.platform === "win32";
    if (!supported) return { supported, enabled: false };
    const args = ["--mlin-background"];
    if (enabled !== undefined) app.setLoginItemSettings({ openAtLogin: z.boolean().parse(enabled), args });
    return { supported, enabled: app.getLoginItemSettings({ args }).openAtLogin };
  });
  handle("grant",(id,paths,minutes)=>access.grant(projectId(id),sourcePaths(paths),positiveInt(minutes,1440)));
  handle("revoke",id=>access.revoke(projectId(id)));
  handle("jobs",()=>{ensureStarted();return runtime.list();});
  handle("read",(id,paths,revision,request)=>{
    const project=projectId(id), selected=sourcePaths(paths), expected=positiveInt(revision,Number.MAX_SAFE_INTEGER);
    const jobId=requestId(request);
    if (!access.canView(project,selected,expected)) throw Error("Project source grant is no longer valid");
    ensureStarted();
    runtime.enqueueProject({id:jobId,projectId:project,paths:selected,grantRevision:expected});
  });
  handle("rules", () => { ensureStarted(); return runtime.rules(); });
  handle("rule-save", (name, project, paths, revision) => {
    ensureStarted();
    runtime.saveRule({
      id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/).parse(name),
      projectId: projectId(project), paths: sourcePaths(paths), grantRevision: positiveInt(revision, Number.MAX_SAFE_INTEGER),
    });
  });
  handle("rule-remove", id => { ensureStarted(); runtime.removeRule(z.string().max(40).parse(id)); });
  handle("webhook-status",()=>{
    const status=webhook.status();
    return status ? {active:true,url:status.url} : {active:false};
  });
  handle("webhook-start",async()=>{
    ensureStarted();
    const current=webhook.status();
    if(current) return {active:true,url:current.url};
    const started=await webhook.start();
    if(closing){await webhook.stop();throw Error("Mlin is closing");}
    return {active:true,url:started.url,token:started.token};
  });
  handle("webhook-stop",async()=>{await webhook.stop();return {active:false};});

  try { ensureStarted(); } catch (error) { console.warn("[mlin-capabilities] unavailable",error); }
  app.once("before-quit",()=>{
    closing = true;
    void webhook.stop().catch(()=>{});
    try { runtime.stop(); } finally { access.close(); }
  });
  return (id: string, command: RemoteCommandEnvelope): unknown => {
    if (closing || !bindingFor(id)) throw Error("Device is not allowed");
    if (command.payload.command === "mlin.documents.list") return access.listDeviceGrants(bindingFor, id);
    if (command.payload.command !== "mlin.documents.read") throw Error("Unsupported document command");
    const { paths } = z.object({ paths: z.array(z.string()).min(1).max(8) }).strict().parse(command.payload.data);
    const binding = bindingFor(id);
    if (!binding) throw Error("Device is not allowed");
    return access.readForDevice(id, candidate => !closing && bindingFor(candidate) === binding ? binding : undefined, projectId(command.projectId), paths);
  };
}
