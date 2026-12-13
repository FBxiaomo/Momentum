import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { MlinCapabilityJob, MlinEventRule, MlinProjectSource } from "../../shared/mlin-project-capabilities";

interface ProjectRequest {id:string; projectId:string; paths:string[]; grantRevision:number}
interface Options {
  read(projectId:string,paths:string[],revision:number):Promise<MlinProjectSource[]>;
  canView(projectId:string,paths:string[],revision:number):boolean;
  now?:()=>number;
}

const maxProjects=128, maxEvents=256, retentionMs=7*24*60*60*1000, maxBytes=32768, maxFileBytes=16384;
type Row=Record<string,unknown>;

function safeId(id:unknown):id is string {
  return typeof id==="string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id);
}
function cleanPaths(input:unknown): string[] {
  if(!Array.isArray(input)||!input.length||input.length>8) throw new Error("Invalid source selection");
  const paths=input.map(raw=>{
    if(typeof raw!=="string"||!raw.length||raw.length>512) throw new Error("Invalid source path");
    const p=raw.replace(/\\/g,"/");
    if (p.startsWith("/") || /[\u0000-\u001f\u007f:*?"<>|]/u.test(p) ||
        !/\.(md|txt)$/i.test(p) || p.split("/").some(s=>!s || s==="." || s===".." || s.startsWith(".") || /[. ]$/.test(s))) {
      throw new Error("Invalid source path");
    }
    return p;
  });
  if(new Set(paths.map(p=>p.toLowerCase())).size!==paths.length) throw new Error("Duplicate source path");
  return paths;
}

function validateSources(paths:string[],sources:unknown):MlinProjectSource[] {
  if(!Array.isArray(sources)||sources.length!==paths.length) throw new Error("Read result does not match selection");
  let bytes=0;
  const selected=paths.map(path=>{
    const source=sources.find(s=>s && typeof s==="object" && s.path===path);
    if (!source || typeof source.text!=="string" || typeof source.truncated!=="boolean") throw new Error("Invalid read result");
    const size=Buffer.byteLength(source.text,"utf8");
    if(size>maxFileBytes || (bytes+=size)>maxBytes) throw new Error("Source result exceeds budget");
    return {path,text:source.text,truncated:source.truncated};
  });
  return selected;
}

// A bounded private inbox. The only delegated capability is reading explicitly selected
// project files. Configured webhook rules can enqueue only this same read capability.
export class MlinCapabilityRuntime {
  private db?:DatabaseSync;
  private active=false;
  private generation=0;
  private queuedWake=false;
  private pendingToken?:string;
  private timer?:ReturnType<typeof setInterval>;
  private lastPrune?:number;
  private readonly now:()=>number;
  constructor(private readonly dbFile:string,private readonly options:Options){this.now=options.now??Date.now;}

  private open():DatabaseSync {
    if(this.db) return this.db;
    if(this.dbFile!==":memory:") mkdirSync(dirname(this.dbFile),{recursive:true});
    const db=new DatabaseSync(this.dbFile);
    try {
      db.exec(`
        PRAGMA busy_timeout=1500; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS mlin_cap_projects(
          id TEXT NOT NULL PRIMARY KEY, project_id TEXT NOT NULL, paths TEXT NOT NULL, revision INTEGER NOT NULL,
          created_at INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('queued','running','completed','blocked')), sources TEXT);
        CREATE INDEX IF NOT EXISTS mlin_cap_due ON mlin_cap_projects(status,created_at,id);
        CREATE TABLE IF NOT EXISTS mlin_cap_children(
          id TEXT NOT NULL PRIMARY KEY, parent_id TEXT NOT NULL UNIQUE REFERENCES mlin_cap_projects(id) ON DELETE CASCADE,
          status TEXT NOT NULL CHECK(status IN ('queued','running','completed','blocked')), token TEXT);
        CREATE TABLE IF NOT EXISTS mlin_cap_events(
          id TEXT NOT NULL PRIMARY KEY, label TEXT NOT NULL, created_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS mlin_cap_rules(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, paths TEXT NOT NULL, revision INTEGER NOT NULL);
        COMMIT;`);
    } catch(error){db.close();throw error;}
    return this.db=db;
  }

  private tx<T>(fn:(db:DatabaseSync)=>T):T {
    const db=this.open();db.exec("BEGIN IMMEDIATE");
    try {const value=fn(db);db.exec("COMMIT");return value;}
    catch(error){if(db.isTransaction)db.exec("ROLLBACK");throw error;}
  }

  private prune(db:DatabaseSync):void {
    const cutoff=this.now()-retentionMs;
    db.prepare("DELETE FROM mlin_cap_events WHERE created_at<=?").run(cutoff);
    db.prepare("DELETE FROM mlin_cap_projects WHERE created_at<=? AND status IN ('completed','blocked')").run(cutoff);
  }

  private allowed(request:ProjectRequest):boolean {
    try{return this.options.canView(request.projectId,[...request.paths],request.grantRevision)===true;}
    catch{return false;}
  }

  private request(row:Row):ProjectRequest {
    return {id:String(row.id),projectId:String(row.project_id),paths:cleanPaths(JSON.parse(String(row.paths))),
      grantRevision:Number(row.revision)};
  }

  enqueueProject(input:ProjectRequest):void {
    if(!input || !safeId(input.id) || !safeId(input.projectId) || !Number.isSafeInteger(input.grantRevision) || input.grantRevision<1)
      throw new Error("Invalid project occurrence");
    const request={id:input.id,projectId:input.projectId,grantRevision:input.grantRevision,paths:cleanPaths(input.paths)};
    if(!this.allowed(request)) throw new Error("Project access is not current");
    this.tx(db => { this.prune(db); this.insertProject(db, request); });
    this.wake();
  }

  private insertProject(db: DatabaseSync, request: ProjectRequest): void {
    const prior=db.prepare("SELECT * FROM mlin_cap_projects WHERE id=?").get(request.id);
    if(prior){
      const old=this.request(prior);
      if(old.projectId!==request.projectId || old.grantRevision!==request.grantRevision || JSON.stringify(old.paths)!==JSON.stringify(request.paths))
        throw new Error("Occurrence id is bound to a different request");
      return;
    }
    if(Number(db.prepare("SELECT count(*) AS n FROM mlin_cap_projects").get()?.n)>=maxProjects)throw new Error("Project inbox capacity reached");
    db.prepare("INSERT INTO mlin_cap_projects VALUES(?,?,?,?,?,'queued',NULL)").run(request.id,request.projectId,JSON.stringify(request.paths),request.grantRevision,this.now());
    db.prepare("INSERT INTO mlin_cap_children VALUES(?,?,'queued',NULL)").run("source:"+request.id,request.id);
  }

  rules(): MlinEventRule[] {
    return this.open().prepare("SELECT * FROM mlin_cap_rules ORDER BY id").all().map(row => {
      const { id, projectId, paths, grantRevision } = this.request(row);
      return { id, projectId, paths, grantRevision };
    });
  }

  saveRule(rule: MlinEventRule): void {
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(rule.id)) throw Error("Invalid rule name");
    const request: ProjectRequest = { ...rule, paths: cleanPaths(rule.paths) };
    if (!this.allowed(request)) throw Error("Project access is not current");
    const db = this.open();
    if (!db.prepare("SELECT 1 FROM mlin_cap_rules WHERE id=?").get(rule.id) && this.rules().length >= 40) throw Error("Too many rules");
    db.prepare("INSERT OR REPLACE INTO mlin_cap_rules VALUES(?,?,?,?)").run(rule.id, rule.projectId, JSON.stringify(request.paths), rule.grantRevision);
  }

  removeRule(id: string) { this.open().prepare("DELETE FROM mlin_cap_rules WHERE id=?").run(id); }

  enqueueEvent(input:{id:string;label:string;ruleId?:string}):boolean {
    if(!input || !safeId(input.id) || typeof input.label!=="string" || !input.label.trim() || input.label.length>128 ||
       /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(input.label)) throw new Error("Invalid event metadata");
    const accepted = this.tx(db=>{
      this.prune(db);
      const id = input.ruleId ? "rule:" + createHash("sha256").update(JSON.stringify([input.ruleId, input.id])).digest("hex") : input.id;
      if(db.prepare("SELECT 1 FROM mlin_cap_events WHERE id=?").get(id))return false;
      if(Number(db.prepare("SELECT count(*) AS n FROM mlin_cap_events").get()?.n)>=maxEvents)throw new Error("Event inbox capacity reached");
      if (input.ruleId) {
        const row = db.prepare("SELECT * FROM mlin_cap_rules WHERE id=?").get(input.ruleId);
        if (!row) return false;
        const request = { ...this.request(row), id };
        if (!this.allowed(request)) return false;
        this.insertProject(db, request);
      }
      db.prepare("INSERT INTO mlin_cap_events VALUES(?,?,?)").run(id,input.label.trim(),this.now());
      return true;
    });
    if (accepted && input.ruleId) this.wake();
    return accepted;
  }

  list():MlinCapabilityJob[] {
    const db=this.open(),cutoff=this.now()-retentionMs;
    const projects=db.prepare(`SELECT p.*,c.id AS child_id FROM mlin_cap_projects p JOIN mlin_cap_children c ON c.parent_id=p.id
      WHERE p.created_at>? OR p.status IN ('queued','running')`).all(cutoff);
    const jobs:MlinCapabilityJob[]=projects.map(row=>{
      const request=this.request(row);
      const visible=this.allowed(request);
      const job:MlinCapabilityJob={id:request.id,kind:"project_read",status:visible?row.status as MlinCapabilityJob["status"]:"blocked",
        createdAt:Number(row.created_at),projectId:request.projectId,childId:String(row.child_id)};
      if(visible){
        job.paths=request.paths;
        if(row.status==="completed"&&typeof row.sources==="string")
          job.sources=validateSources(request.paths,JSON.parse(row.sources));
      }
      return job;
    });
    for(const row of db.prepare("SELECT * FROM mlin_cap_events WHERE created_at>?").all(cutoff))
      jobs.push({id:String(row.id),kind:"event",status:String(row.id).startsWith("rule:")?"completed":"awaiting_review",createdAt:Number(row.created_at),label:String(row.label)});
    return jobs.sort((a,b)=>b.createdAt-a.createdAt||a.kind.localeCompare(b.kind)||a.id.localeCompare(b.id));
  }

  private finish(request:ProjectRequest,token:string,sources:MlinProjectSource[]|null):void {
    this.tx(db=>{
      const child=db.prepare("SELECT id FROM mlin_cap_children WHERE parent_id=? AND status='running' AND token=?").get(request.id,token);
      if(!child)return;
      const allowed=sources!==null&&this.allowed(request),status=allowed?"completed":"blocked";
      db.prepare("UPDATE mlin_cap_children SET status=?,token=NULL WHERE id=?").run(status,child.id);
      db.prepare("UPDATE mlin_cap_projects SET status=?,sources=? WHERE id=?").run(status,allowed?JSON.stringify(sources):null,request.id);
    });
  }

  private async consume():Promise<void>{
    if(!this.active||this.pendingToken)return;
    const now=this.now();
    if(this.lastPrune===undefined || Math.abs(now-this.lastPrune)>60000){this.tx(db=>this.prune(db));this.lastPrune=now;}
    if(!this.open().prepare("SELECT 1 FROM mlin_cap_projects WHERE status='queued' LIMIT 1").get())return;
    const token=randomUUID(),generation=this.generation;
    const req=this.tx(db=>{
      const row=db.prepare("SELECT * FROM mlin_cap_projects WHERE status='queued' ORDER BY created_at,id LIMIT 1").get();
      if(!row)return;
      const request=this.request(row);
      db.prepare("UPDATE mlin_cap_projects SET status='running' WHERE id=?").run(request.id);
      db.prepare("UPDATE mlin_cap_children SET status='running',token=? WHERE parent_id=?").run(token,request.id);
      return request;
    });
    if(!req)return;
    this.pendingToken=token;
    try{
      let sources:MlinProjectSource[]|null=null;
      if(this.allowed(req)){
        try{sources=validateSources(req.paths,await this.options.read(req.projectId,[...req.paths],req.grantRevision));}
        catch{sources=null;}
      }
      if(this.active && generation===this.generation)this.finish(req,token,sources);
    } finally {
      if(this.active&&generation===this.generation){this.pendingToken=undefined;this.wake();}
    }
  }

  private wake():void {
    if(!this.active||this.queuedWake||this.pendingToken)return;
    this.queuedWake=true;
    const generation=this.generation;
    queueMicrotask(()=>{
      if(!this.active||generation!==this.generation)return;
      this.queuedWake=false;
      void this.consume().catch(error=>console.error("[mlin-capability] inbox worker failed",error));
    });
  }

  start():void {
    if(this.active)return;
    this.tx(db=>{
      this.prune(db);
      // This runtime runs in the Electron primary process. Interrupted children may be
      // resumed because the sole capability has no external side effect and is reauthorized.
      db.exec("UPDATE mlin_cap_children SET status='queued',token=NULL WHERE status='running'; UPDATE mlin_cap_projects SET status='queued' WHERE status='running';");
    });
    this.active=true;this.generation++;this.lastPrune=this.now();
    this.timer=setInterval(()=>this.wake(),1000);this.timer.unref?.();this.wake();
  }
  stop():void {
    this.active=false;this.generation++;this.pendingToken=undefined;this.queuedWake=false;
    if(this.timer)clearInterval(this.timer);
    this.timer=undefined;this.db?.close();this.db=undefined;
  }
}
