import fs from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import { emHome } from "../utils/paths";
import { pathHitsAny, protectedCredentialPaths } from "./permission/access-policy";
import type { MlinProjectGrant, MlinProjectSource, MlinRemoteGrant } from "../../shared/mlin-project-capabilities";

const MAX_PATHS=8, MAX_BYTES=16*1024, TOTAL_BYTES=32*1024;
const blocked=/^(?:secrets?|credentials?|passwords?|tokens?|api[-_ ]?keys?|private[-_ ]?keys?|auth|oauth|accounts?|sessions?|env(?:ironment)?|config[-_ ]?backups?|node_modules|AppData|\.momentum)(?:$|[.\s_-])/i;
const privateFile=/(?:^|[.\s_-])(?:secrets?|credentials?|passwords?|passphrase|environ(?:ment)?|env|api[-_ ]?keys?|private[-_ ]?keys?|tokens?|access[-_ ]?key|id_rsa|oauth)(?:[.\s_-]|$)|密[钥码]|凭据|令牌/i;
type Identity={real:string;dev:string;ino:string};
type Registered={id:string;name:string;path:string};
type Row={project_id:string;rev:number;until_ms:number;snapshot:string};
type DeviceGrantRow = {
  device_id: string; project_id: string; binding: string; revision: number; until_ms: number; paths: string; stamp: string;
};
type Scope={root:Identity;files:Record<string,Identity>};
const failure=()=>new Error("项目文档超出授权、已变更，或授权已失效。");
function idOK(id:string) { return typeof id==="string" && id.length>0 && id.length<=180 && !/[\x00-\x1f]/.test(id); }
function names(input:string[]):string[] {
  if(!Array.isArray(input)||input.length<1||input.length>MAX_PATHS) throw failure();
  const safe=input.map(item=>{
    if(typeof item!=="string"||item.length>480||!item||item.trim()!==item||/[:*?"<>|\x00-\x1f\x7f]/.test(item)||path.isAbsolute(item)||path.win32.isAbsolute(item)) throw failure();
    const parts=item.replaceAll("\\","/").split("/");
    if(parts.length>10||parts.some(p=>!p||p.length>160||p.startsWith(".")||/[. ]$/.test(p)||p.trim()!==p||
      /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(p)||blocked.test(p)||privateFile.test(p)||
      ["__proto__","constructor","prototype"].includes(p.toLowerCase()))) throw failure();
    if(!/\.(?:md|txt)$/i.test(parts.at(-1)!)) throw failure();
    return parts.join("/");
  });
  if(new Set(safe.map(p=>p.toLowerCase())).size!==safe.length) throw failure();
  return safe;
}
function equalIdentity(a:Identity,b:Identity) { return a.real===b.real && a.dev===b.dev && a.ino===b.ino; }
function identity(p:string,directory:boolean):Identity {
  const stat=fs.lstatSync(p,{bigint:true});
  if(stat.isSymbolicLink() || (directory?!stat.isDirectory():!stat.isFile()||stat.nlink!==1n) || !stat.ino) throw failure();
  const real=fs.realpathSync.native(p);
  // An alias for a different path (including Windows junctions) is not an accepted grant.
  if(path.relative(real,p)!=="") throw failure();
  return {real,dev:String(stat.dev),ino:String(stat.ino)};
}
function rootOf(p:Registered):Identity {
  const raw=p.path;
  if(!raw || !path.isAbsolute(raw) || /^(?:\\\\|\/\/)/.test(raw)) throw failure();
  const normalized=path.resolve(raw),root=path.parse(normalized).root;
  if(normalized===root || path.relative(normalized,os.homedir())==="" || pathHitsAny(normalized,[emHome(),...protectedCredentialPaths()],root)) throw failure();
  let current=root;
  for(const component of path.relative(root,normalized).split(path.sep)) {
    if(!component || component.startsWith(".")) throw failure();
    current=path.join(current,component);
    identity(current,true);
  }
  return identity(normalized,true);
}
function inspect(root:Identity,rel:string):Identity {
  const parts=rel.split("/");let file=root.real;
  for(const part of parts.slice(0,-1)){file=path.join(file,part);identity(file,true);}
  file=path.join(file,parts.at(-1)!);
  if(pathHitsAny(file,[emHome(),...protectedCredentialPaths()],root.real)) throw failure();
  const value=identity(file,false);
  if(path.relative(root.real,value.real).startsWith(".."+path.sep)) throw failure();
  return value;
}
export class MlinProjectAccess {
  private db?:DatabaseSync;
  private closed = false;
  constructor(private readonly dbFile:string,private readonly resolveProject:(id:string)=>Registered|undefined,private readonly now=Date.now) {}
  private open() {
    if (this.closed) throw failure();
    if(this.db)return this.db;
    if(this.dbFile!==":memory:") fs.mkdirSync(path.dirname(this.dbFile),{recursive:true});
    const db=new DatabaseSync(this.dbFile);
    try { db.exec("PRAGMA busy_timeout=1500; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS project_grants(project_id TEXT PRIMARY KEY,rev INTEGER NOT NULL,until_ms INTEGER NOT NULL,snapshot TEXT NOT NULL)"); }
    catch(e){db.close();throw e;}
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS device_grants(
        device_id TEXT NOT NULL, project_id TEXT NOT NULL, binding TEXT NOT NULL,
        revision INTEGER NOT NULL, until_ms INTEGER NOT NULL, paths TEXT NOT NULL,
        stamp TEXT NOT NULL, PRIMARY KEY(device_id,project_id))`);
    } catch (error) { db.close(); throw error; }
    return this.db=db;
  }
  private project(id:string) {if(!idOK(id))throw failure();const p=this.resolveProject(id);if(!p||p.id!==id||!p.name)throw failure();return p;}
  private row(id:string) { return this.open().prepare("SELECT * FROM project_grants WHERE project_id=?").get(id) as Row|undefined; }
  private valid(id:string,requested?:string[],revision?:number) {
    const row=this.row(id);
    if(!row||this.now()>=row.until_ms||row.until_ms===0||(revision!==undefined&&row.rev!==revision))throw failure();
    const scope:Scope=JSON.parse(row.snapshot),project=this.project(id),root=rootOf(project);
    if(!equalIdentity(root,scope.root))throw failure();
    const approved=names(Object.keys(scope.files)), selected=requested??approved;
    for(const rel of selected) {
      if(!Object.hasOwn(scope.files,rel)||!equalIdentity(inspect(root,rel),scope.files[rel]))throw failure();
    }
    return {grant:{projectId:id,projectName:project.name,paths:approved,revision:row.rev,expiresAt:row.until_ms} satisfies MlinProjectGrant,scope,root};
  }
  grant(id:string,paths:string[],ttlMinutes:number):MlinProjectGrant {
    if(!Number.isSafeInteger(ttlMinutes)||ttlMinutes<1||ttlMinutes>1440)throw failure();
    const p=this.project(id),selected=names(paths),root=rootOf(p),files:Record<string,Identity>=Object.create(null);
    for(const rel of selected) files[rel]=inspect(root,rel);
    if(!equalIdentity(root,rootOf(this.project(id))))throw failure();
    const until=this.now()+ttlMinutes*60_000;
    const row=this.open().prepare("INSERT INTO project_grants VALUES (?,1,?,?) ON CONFLICT(project_id) DO UPDATE SET rev=rev+1,until_ms=excluded.until_ms,snapshot=excluded.snapshot RETURNING rev")
      .get(id,until,JSON.stringify({root,files})) as {rev:number};
    return {projectId:id,projectName:p.name,paths:selected,revision:row.rev,expiresAt:until};
  }
  revoke(id:string) {
    if(!idOK(id))throw failure();
    // Retain only the generation watermark; a re-grant can never revive old consent.
    this.open().prepare("UPDATE project_grants SET rev=rev+1,until_ms=0,snapshot='{}' WHERE project_id=? AND until_ms!=0").run(id);
  }
  list():MlinProjectGrant[] {
    const rows=this.open().prepare("SELECT project_id FROM project_grants WHERE until_ms>? ORDER BY project_id").all(this.now());
    return rows.flatMap(r=>{try{return [this.valid(String(r.project_id)).grant];}catch{return [];}});
  }
  canView(id:string,paths:string[],revision:number):boolean {
    if(!Number.isSafeInteger(revision)||revision<=0)return false;
    try { this.valid(id,names(paths),revision);return true; } catch {return false;}
  }
  async read(id:string,paths:string[],revision:number):Promise<MlinProjectSource[]> {
    const selected=names(paths);
    if(!Number.isSafeInteger(revision)||revision<1)throw failure();
    const results:MlinProjectSource[]=[];
    const limit=Math.min(MAX_BYTES,Math.floor(TOTAL_BYTES/selected.length));
    for(const rel of selected){
      const {scope}=this.valid(id,selected,revision),expected=scope.files[rel];
      const file=await fs.promises.open(expected.real,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0));
      try {
        const stat=await file.stat({bigint:true});
        if(!stat.isFile() || stat.nlink!==1n || String(stat.dev)!==expected.dev || String(stat.ino)!==expected.ino) throw failure();
        const buffer=Buffer.alloc(limit);let length=0;
        while(length<buffer.length){const part=await file.read(buffer,length,buffer.length-length,length);if(!part.bytesRead)break;length+=part.bytesRead;}
        const truncated=stat.size>BigInt(limit);
        const text=new TextDecoder("utf-8",{fatal:true}).decode(buffer.subarray(0,Math.min(limit,length)),{stream:truncated});
        if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ||
          /-----BEGIN [^\n]{0,40}PRIVATE KEY-----|(?:api[_-]?key|password|access[_-]?token)\s*[:=]\s*[^\s]{6,}/i.test(text))throw failure();
        const after=await file.stat({bigint:true});
        if(stat.size!==after.size||stat.mtimeNs!==after.mtimeNs||stat.ctimeNs!==after.ctimeNs||after.nlink!==1n)throw failure();
        this.valid(id,selected,revision);
        results.push({path:rel,text,truncated});
      } finally { await file.close(); }
    }
    this.valid(id,selected,revision);
    return results;
  }
  grantDevice(deviceId: string, binding: string, projectId: string, paths: string[], revision: number, minutes: number): MlinRemoteGrant {
    if (!idOK(deviceId) || !binding || !Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440) throw failure();
    const selected = names(paths);
    const { grant } = this.valid(projectId, selected, revision);
    const expiresAt = Math.min(grant.expiresAt, this.now() + minutes * 60_000);
    this.open().prepare("INSERT OR REPLACE INTO device_grants VALUES(?,?,?,?,?,?,?)")
      .run(deviceId, projectId, binding, revision, expiresAt, JSON.stringify(selected), randomUUID());
    return { deviceId, projectId, projectName: grant.projectName, paths: selected, expiresAt };
  }
  revokeDeviceGrant(deviceId: string, projectId: string) {
    this.open().prepare("DELETE FROM device_grants WHERE device_id=? AND project_id=?").run(deviceId, projectId);
  }
  listDeviceGrants(bindingFor: (id: string) => string | undefined, deviceId?: string): MlinRemoteGrant[] {
    const db = this.open();
    db.prepare("DELETE FROM device_grants WHERE until_ms<=?").run(this.now());
    const rows = (deviceId === undefined ? db.prepare("SELECT * FROM device_grants ORDER BY project_id,device_id").all()
      : db.prepare("SELECT * FROM device_grants WHERE device_id=? ORDER BY project_id").all(deviceId)) as DeviceGrantRow[];
    return rows.flatMap(row => {
      if (bindingFor(row.device_id) !== row.binding) return [];
      try {
        const paths = names(JSON.parse(row.paths));
        const { grant } = this.valid(row.project_id, paths, row.revision);
        return [{ deviceId: row.device_id, projectId: row.project_id, projectName: grant.projectName, paths, expiresAt: row.until_ms }];
      } catch { return []; }
    });
  }
  async readForDevice(deviceId: string, bindingFor: (id: string) => string | undefined, projectId: string, paths: string[]) {
    const selected = names(paths);
    const get = () => {
      const currentBinding = bindingFor(deviceId);
      if (!currentBinding) throw failure();
      const row = this.open().prepare("SELECT * FROM device_grants WHERE device_id=? AND project_id=?").get(deviceId, projectId) as DeviceGrantRow | undefined;
      if (!row || row.until_ms <= this.now() || row.binding !== currentBinding) throw failure();
      const approved = names(JSON.parse(row.paths));
      if (!selected.every(file => approved.includes(file))) throw failure();
      return row;
    };
    const row = get();
    const sources = await this.read(projectId, selected, row.revision);
    if (row.stamp !== get().stamp) throw failure();
    return sources;
  }
  close() {
    this.closed = true;
    this.db?.close();
    this.db = undefined;
  }
}
