import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";
import { HISTORY_LIMIT, HISTORY_PAGE, type HistoryBranch, type HistoryDetail, type ProjectHistory } from "../../shared/project-history";

const execute = promisify(execFile);
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export async function gitReadOnly(root: string, git: string) {
  const cwd = await realpath(root);
  const env = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  const invoke = async (args: string[], input?: string) => {
    const task = execute(git, ["--no-pager", "--literal-pathspecs",
    "-c", "color.ui=false", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false", ...args], {
    cwd, env: { ...env, GIT_OPTIONAL_LOCKS:"0", GIT_TERMINAL_PROMPT:"0", GIT_NO_LAZY_FETCH:"1", GIT_ALLOW_PROTOCOL:"" },
    encoding:"utf8", windowsHide:true, timeout:10000, maxBuffer:4*1024*1024,
  });
    if (input !== undefined) {
      // --stdin keeps even thousands of object names below Windows argv limits.
      task.child.stdin?.on("error", () => { /* Git exit status below is authoritative. */ });
      task.child.stdin?.end(input);
    }
    return (await task).stdout;
  };
  const run = Object.assign((...args: string[]) => invoke(args), { withInput: invoke, cwd });
  const top = (await run("rev-parse", "--show-toplevel")).trimEnd();
  if (path.relative(cwd, await realpath(top))) throw Error("Open the repository root first");
  return run;
}
async function optional(call: Promise<string>, expectedExit: number) {
  try { return (await call).trimEnd() || null; } catch(e) {
    if((e as NodeJS.ErrnoException & {code:number}).code === expectedExit) return null;
    throw e;
  }
}
export async function readHistoryBranches(root: string, git = "git"): Promise<HistoryBranch[]> {
  const run = await gitReadOnly(root,git);
  const refs = await run("for-each-ref","--sort=refname","--format=%(objectname)%09%(refname)%09%(symref)","refs/heads/","refs/remotes/");
  return refs.split(/\r?\n/).filter(Boolean).flatMap(record => {
    const [id,ref,symref] = record.split("\t");
    if (!oid.test(id) || !ref) throw Error("Invalid branch record");
    if (symref) return [];
    const local = ref.startsWith("refs/heads/");
    return [{name:ref.slice((local?"refs/heads/":"refs/remotes/").length),id,kind:local?"local" as const:"remote" as const}];
  });
}

// A small demand-loaded block amortizes Git startup over sequential pages.
const BLOCK_SIZE=HISTORY_PAGE*4;
const CACHE_TTL_MS=20_000;
const MAX_HISTORY_BLOCKS=8;
type Commits=ProjectHistory["commits"];
export class HistoryBlockCache {
  private blocks=new Map<string,{repo:string; expires:number; value:Promise<Commits>}>();
  private sweep?:ReturnType<typeof setTimeout>;
  private scheduleSweep(){
    if(this.sweep||!this.blocks.size)return;
    const firstExpiry=Math.min(...Array.from(this.blocks.values(),v=>v.expires));
    this.sweep=setTimeout(()=>{
      this.sweep=undefined;const now=Date.now();
      for(const [id,entry] of this.blocks)if(entry.expires<=now)this.blocks.delete(id);
      this.scheduleSweep();
    },Math.max(1,firstExpiry-Date.now()));
    this.sweep.unref(); // idle graphs must neither retain blocks indefinitely nor keep Electron alive
  }
  async read(repo:string,revision:string,start:number,refresh:boolean,load:()=>Promise<Commits>):Promise<Commits> {
    const key=JSON.stringify([repo,revision,start]);
    const now=Date.now();
    for (const [id,entry] of this.blocks) {
      if (entry.expires<=now || (refresh && entry.repo===repo)) this.blocks.delete(id);
    }
    const existing=this.blocks.get(key);
    if(existing) {
      this.blocks.delete(key);this.blocks.set(key,existing);
      return existing.value;
    }
    const value=load();
    const entry={repo,expires:now+CACHE_TTL_MS,value};
    this.blocks.set(key,entry);this.scheduleSweep();
    if(this.blocks.size>MAX_HISTORY_BLOCKS) this.blocks.delete(this.blocks.keys().next().value!);
    try {
      const commits=await value;
      // Large subjects/labels must not make bounded block count unbounded bytes.
      let estimated=0;
      for(const c of commits){
        // Conservative UTF-16 payload estimate; do not allocate a second serialized copy to weigh it.
        estimated+=192+2*(c.id.length+c.date.length+c.author.length+c.subject.length+c.refs.length);
        for(const parent of c.parents)estimated+=16+2*parent.length;
        if(estimated>512*1024){if(this.blocks.get(key)===entry)this.blocks.delete(key);break}
      }
      return commits;
    } catch(e) {
      if(this.blocks.get(key)===entry) this.blocks.delete(key);
      throw e;
    }
  }
}
const historyBlocks=new HistoryBlockCache();

export async function readProjectHistory(root: string, limit = HISTORY_PAGE, git = "git", skip = 0, tip?: string): Promise<ProjectHistory> {
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 0x7fffffff) throw Error("Invalid history offset");
  if (tip !== undefined && (typeof tip !== "string" || !oid.test(tip))) throw Error("Invalid branch tip");
  if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_LIMIT) throw Error("Invalid history limit");
  const run = await gitReadOnly(root,git);
  // Resolve the complete reference set and attached HEAD in a single Git process.
  // Detached/unborn HEAD require a fallback; no process is spawned per branch.
  const refRows = tip ? "" : await run("for-each-ref", "--sort=refname", "--format=%(objectname)%09%(refname)%09%(HEAD)",
    "refs/heads/", "refs/remotes/", "refs/tags/");
  const refs=refRows.split(/\r?\n/).filter(Boolean).map(row=>row.split("\t"));
  const attached=refs.find(([,name,flag])=>flag==="*" && name.startsWith("refs/heads/"));
  const [head,branch] = attached ? [attached[0],attached[1].slice("refs/heads/".length)] :
    await Promise.all([optional(run("rev-parse","--verify","--quiet","HEAD^{commit}"),1),
      optional(run("symbolic-ref","--quiet","--short","HEAD"),1)]);
  // Pipe immutable roots so a concurrent ref move cannot change the walk.
  const roots = tip ? [tip] : [...new Set([...(head ? [head] : []), ...refs.map(([id])=>id)])];
  if (roots.some(id => !oid.test(id))) throw Error("Invalid Git root");
  const input = roots.join("\n");
  const revision = createHash("sha256").update(tip ?? [head,branch,refRows].join("\0")).digest("hex");
  if (!roots.length) return {head,branch,revision,commits:[],hasMore:false};
  const load=async(start:number,count:number):Promise<Commits>=>{
    const raw = await run.withInput(["log","--no-show-signature","--topo-order","--decorate=short","-z",
      "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D","--max-count="+(count+1),"--skip="+start,"--stdin","--"],input+"\n");
    const fields = raw.split("\0"); if(fields.at(-1)==="") fields.pop();
    const commits: Commits=[];
    for(let i=0;i+5<fields.length;i+=6) {
      const [id,parents,author,date,subject,refs] = fields.slice(i,i+6);
      if(!oid.test(id)) throw Error("Invalid Git history record");
      commits.push({id,parents:parents.split(" ").filter(Boolean),author,date,subject,refs});
    }
    return commits;
  };
  let commits:Commits;
  if(!tip && limit===HISTORY_PAGE && skip%HISTORY_PAGE===0){
    const start=Math.floor(skip/BLOCK_SIZE)*BLOCK_SIZE;
    try{
      const block=await historyBlocks.read(JSON.stringify([run.cwd,git]),revision,start,skip===0,()=>load(start,BLOCK_SIZE));
      commits=block.slice(skip-start,skip-start+limit+1);
    } catch(error) {
      // An oversized block must not prevent accessing a formerly valid page.
      if((error as NodeJS.ErrnoException).code!=="ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
      commits=await load(skip,limit);
    }
  } else commits=await load(skip,limit);
  return {head,branch,revision,commits:commits.slice(0,limit),hasMore:commits.length>limit};
}
/** Compare a merge to its first parent; no external diff, textconv, pager or rename helpers. */
export async function readHistoryDetail(root: string, id: string, git = "git"): Promise<HistoryDetail> {
  if(typeof id!=="string" || !oid.test(id)) throw Error("Invalid commit id");
  const run=await gitReadOnly(root,git);
  // The commit header enforces exact object identity (annotated tags, trees
  // and blobs are not commits). first-parent diff is relative to the merge's
  // first parent, not a combined diff, and --root includes initial files.
  const output=await run("show","--first-parent","--diff-merges=first-parent","-1","--format=%H%x00",
    "--root","--no-ext-diff","--no-textconv","--no-renames","--numstat","-z",id+"^{commit}","--");
  const header=id+"\0\0";
  if (!output.startsWith(header)) throw Error("Not a commit");
  const raw=output.slice(header.length).replace(/^\n/,"");
  const records=raw.split("\0").filter(Boolean);
  const files = records.slice(0,240).map(line=>{
    const a=line.indexOf("\t"), b=line.indexOf("\t",a+1);
    if(a<0 || b<0) throw Error("Invalid Git file record");
    const count=(s:string)=>s==="-"?null:Number(s);
    return {path:line.slice(b+1),added:count(line.slice(0,a)),removed:count(line.slice(a+1,b))};
  });
  return {files,total:records.length};
}
