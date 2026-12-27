import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { GitCommitDiff, GitCommitFile, GitCommitRequest, GitCommitResult, GitCommitSnapshot } from "../../shared/git-commit";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";
import { gitReadOnly } from "./project-history";
import { withGitMutationLock } from "./git-commit-lock";

const exec = promisify(execFile);
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const HASH = /^[a-f0-9]{64}$/;
const MAX_FILES = 10000;
const MAX_SELECTION = 2048;
const DIFF_LIMIT = 128 * 1024;
type Reader = Awaited<ReturnType<typeof gitReadOnly>>;
const errorCode = (err: unknown): unknown => (err as { code?: unknown })?.code;
async function optionalGit(value: Promise<string>, absent: number) {
  try { return (await value).trimEnd() || null; }
  catch (err) { if (errorCode(err) === absent) return null; throw err; }
}
async function indexFingerprint(name: string): Promise<string | null> {
  try {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(name)) hash.update(chunk);
    return hash.digest("hex");
  } catch (err) { if (errorCode(err) === "ENOENT") return null; throw err; }
}
function validPath(name: string) {
  return name.length > 0 && !name.includes("\u0000") && !name.includes("\ufffd") &&
    !path.isAbsolute(name) && !path.win32.isAbsolute(name) &&
    !name.split(process.platform === "win32" ? /[\\/]/ : "/").some(x => !x || x === "." || x === ".." || x.toLowerCase() === ".git");
}
// Git's porcelain -z form does not quote newlines or non-ASCII names. Disabling rename
// detection exposes both concrete paths (deletion + addition) so one cannot capture a hidden path.
async function statusFiles(read: Reader, untracked: "all" | "no" = "all"): Promise<GitCommitFile[]> {
  const text = await read("status", "--porcelain=v1", "-z", "--no-renames", `--untracked-files=${untracked}`, "--ignore-submodules=none");
  const records = text.split("\u0000"); records.pop();
  if (records.length > MAX_FILES) throw Error("GIT_TOO_LARGE");
  return records.map(record => {
    if (record.length < 4 || record[2] !== " ") throw Error("GIT_INVALID_STATUS");
    const [x, y] = record;
    const name = record.slice(3), xy = x + y, change = (x === " " ? y : x);
    const conflict = ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(xy);
    const reason = !validPath(name) ? "GIT_UNSUPPORTED_PATH" : conflict ? "GIT_CONFLICT" :
      x !== " " && y !== " " && xy !== "??" ? "GIT_PARTIAL_STAGE" : null;
    return {path:name, index:x.trim() || ".", worktree:y.trim() || ".",
      status: conflict ? "conflict" : xy === "??" ? "untracked" : change === "A" ? "added" :
        change === "D" ? "deleted" : change === "M" ? "modified" : "other",
      selectable: !reason, reason};
  });
}
async function safeParent(root: string, name: string) {
  const parent = path.dirname(path.join(root, name));
  // Git can report tracked deletions under a removed/changed parent. Do not follow a
  // symlink/junction to inspect or collect data from a different directory.
  for (let dir = parent; dir !== root; dir = path.dirname(dir)) {
    const rel = path.relative(root, dir);
    if (!rel || rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw Error("GIT_UNSUPPORTED_PATH");
    try { const st = await fs.lstat(dir); if (!st.isDirectory() || st.isSymbolicLink()) throw Error("GIT_UNSUPPORTED_PATH"); }
    catch (err) { if (errorCode(err) !== "ENOENT") throw err; }
  }
}
async function realGitAdmin(read: Reader) {
  return fs.realpath((await read("rev-parse", "--absolute-git-dir")).trimEnd());
}
async function paused(admin: string) {
  const names = ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-apply","rebase-merge","sequencer","BISECT_START"];
  const found = await Promise.all(names.map(async name => {
    try { await fs.lstat(path.join(admin,name)); return true; }
    catch (err) { if (errorCode(err) === "ENOENT") return false; throw err; }
  }));
  return found.some(Boolean);
}
async function snapshot(read: Reader): Promise<GitCommitSnapshot> {
  const [head, ref, admin, files] = await Promise.all([
    optionalGit(read("rev-parse","--verify","--quiet","HEAD^{commit}"),1),
    optionalGit(read("symbolic-ref","-q","HEAD"),1), realGitAdmin(read), statusFiles(read),
  ]);
  const branch = ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
  if (head !== null && !OID.test(head)) throw Error("GIT_INVALID_HEAD");
  const [index, active] = await Promise.all([indexFingerprint(path.join(admin,"index")), paused(admin)]);
  const blockedReason = !branch ? "GIT_DETACHED" : active || files.some(f => f.status === "conflict") ? "GIT_IN_PROGRESS" : null;
  const hash = createHash("sha256").update(JSON.stringify([head,branch,blockedReason,index]));
  for (let i = 0; i < files.length; i += 16) {
    const details = await Promise.all(files.slice(i,i+16).map(async file => {
      let state = "missing";
      if (validPath(file.path)) try {
        await safeParent(read.cwd,file.path);
        const stat = await fs.lstat(path.join(read.cwd,file.path),{bigint:true});
        if (stat.isDirectory()) file.reason = "GIT_SUBMODULE";
        else if (!stat.isFile() && !stat.isSymbolicLink()) file.reason = "GIT_UNSUPPORTED_PATH";
        if (file.reason) file.selectable = false;
        state = [stat.ino,stat.mode,stat.size,stat.ctimeNs,stat.mtimeNs].join(":");
      } catch (err) {
        if (err instanceof Error && err.message === "GIT_UNSUPPORTED_PATH") {
          file.reason = err.message; file.selectable = false;
        } else if (errorCode(err) !== "ENOENT") throw err;
      }
      return [file.path,file.index,file.worktree,file.reason,state];
    }));
    hash.update(JSON.stringify(details));
  }
  return {head,branch,files,revision:hash.digest("hex"),blockedReason};
}
export async function readGitCommitStatus(root: string, git = "git") { return snapshot(await gitReadOnly(root,git)); }
export async function readGitCommitCount(root: string, git = "git") { return (await statusFiles(await gitReadOnly(root,git), "no")).length; }

function gitEnv() {
  const env = sanitizeInheritedEnvironment(process.env,{scope:"strict",stripUnsafeExecution:true});
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  return {...env,GIT_TERMINAL_PROMPT:"0",GIT_NO_LAZY_FETCH:"1",GIT_ALLOW_PROTOCOL:"",GIT_OPTIONAL_LOCKS:"0"};
}
function runGit(root: string, git: string, args: string[], options?: {index?:string; input?:string; diff?:boolean; okOne?:boolean}) {
  const cmd=exec(git,["--no-pager","--literal-pathspecs","-c","color.ui=false","-c","core.fsmonitor=false",...args],{
    cwd:root,windowsHide:true,env:{...gitEnv(), ...(options?.index ? {GIT_INDEX_FILE:options.index} : {})},
    encoding:"buffer",timeout:60000,maxBuffer:options?.diff ? DIFF_LIMIT + 1 : 4*1024*1024,
  });
  cmd.child.stdin?.on("error",()=>{/* Process status is authoritative. */});
  cmd.child.stdin?.end(options?.input ?? "");
  return cmd.then(r=>({bytes:r.stdout,truncated:false}),err=>{
    if (options?.diff && (err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || options.okOne && err.code === 1)) {
      return {bytes:Buffer.from(err.stdout ?? ""),truncated:err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"};
    }
    throw err;
  });
}
function preview(name: string, bytes: Buffer, cut=false): GitCommitDiff {
  const text=bytes.subarray(0,DIFF_LIMIT).toString("utf8"), binary=bytes.includes(0) || /(^|\n)Binary files .+ differ(\r?\n|$)/.test(text);
  return {path:name,binary,text:binary ? "" : text,truncated:cut || bytes.length>DIFF_LIMIT};
}
export async function readGitCommitDiff(root: string, name: unknown, revision: unknown, git = "git"): Promise<GitCommitDiff> {
  if (typeof name !== "string" || !validPath(name) || typeof revision !== "string" || !HASH.test(revision)) throw Error("GIT_INVALID_REQUEST");
  const read=await gitReadOnly(root,git), state=await snapshot(read);
  if (state.revision !== revision) throw Error("GIT_STALE");
  const file=state.files.find(f=>f.path===name);
  if (!file || file.reason === "GIT_UNSUPPORTED_PATH" || file.reason === "GIT_SUBMODULE") throw Error("GIT_UNSELECTABLE");
  if (file.status === "untracked") {
    await safeParent(read.cwd,name);
    const full=path.join(read.cwd,name),st=await fs.lstat(full);
    if (st.isSymbolicLink()) return preview(name,Buffer.from("+" + await fs.readlink(full)));
    // Open only a regular file whose resolved location is still inside this checkout.
    if(!st.isFile() || path.relative(read.cwd,await fs.realpath(full)) !== path.normalize(name)) throw Error("GIT_UNSUPPORTED_PATH");
    const handle=await fs.open(full,"r");
    try {
      const opened=await handle.stat();
      if (!opened.isFile() || opened.ino!==st.ino || opened.dev!==st.dev) throw Error("GIT_STALE");
      const buf=Buffer.alloc(Math.min(DIFF_LIMIT+1,opened.size)),{bytesRead}=await handle.read(buf,0,buf.length,0);
      const result=preview(name,buf.subarray(0,bytesRead),opened.size>DIFF_LIMIT);
      if (!result.binary && result.text) result.text = result.text.replace(/^/gm,"+");
      return result;
    } finally {await handle.close();}
  }
  const args=["diff","--no-color","--no-renames","--no-ext-diff","--no-textconv"];
  const base=state.head ? [state.head] : ["--cached"];
  const result=await runGit(read.cwd,git,[...args,...base,"--",name],{diff:true});
  return preview(name,result.bytes,result.truncated);
}
function validate(value: unknown): GitCommitRequest {
  if (!value || typeof value!=="object") throw Error("GIT_INVALID_REQUEST");
  const r=value as Partial<GitCommitRequest>;
  if (typeof r.revision!=="string" || !HASH.test(r.revision) || typeof r.message!=="string" || !r.message.trim() ||
      r.message.includes("\u0000") || Buffer.byteLength(r.message)>8192 || !Array.isArray(r.paths) || !r.paths.length ||
      r.paths.length>MAX_SELECTION || !r.paths.every(p=>typeof p==="string" && validPath(p)) || new Set(r.paths).size!==r.paths.length)
    throw Error("GIT_INVALID_REQUEST");
  return {revision:r.revision,message:r.message.trim(),paths:[...r.paths]};
}
async function assertCommitPolicy(read: Reader) {
  // Plumbing commits do not execute commit hooks. Never bypass a project that relies on them.
  const names = ["pre-commit","prepare-commit-msg","commit-msg","post-commit","reference-transaction","post-index-change"];
  const hooks = (await read("rev-parse","--path-format=absolute","--git-path","hooks")).trimEnd();
  await Promise.all(names.map(async name=>{
    const filename=path.join(hooks,name);
    try {const st=await fs.stat(filename); if(st.isFile() && (process.platform==="win32" || (st.mode&0o111)!==0)) throw Error("GIT_COMMIT_HOOK");}
    catch(err){if(errorCode(err)!=="ENOENT")throw err;}
  }));
}
export async function saveGitCommit(root: string, payload: unknown, git = "git", assertWritable: ()=>void|Promise<void> = ()=>{}, reserve?: (root:string)=>()=>void): Promise<GitCommitResult> {
  const req=validate(payload);
  return withGitMutationLock(root, async () => {
    const release = reserve?.(root);
    try {
      return await saveSelected(root, req, git, assertWritable);
    } finally { release?.(); }
  }, git);
}

async function saveSelected(root: string, req: GitCommitRequest, git: string, assertWritable: () => void | Promise<void>): Promise<GitCommitResult> {
    await assertWritable();
    const read=await gitReadOnly(root,git), before=await snapshot(read);
    if(before.revision!==req.revision) throw Error("GIT_STALE");
    if(before.blockedReason || !before.branch) throw Error(before.blockedReason || "GIT_DETACHED");
    const allowed=new Set(before.files.filter(f=>f.selectable).map(f=>f.path));
    if (!req.paths.every(p=>allowed.has(p))) throw Error("GIT_UNSELECTABLE");
    await assertCommitPolicy(read);
    const admin=await realGitAdmin(read), index=path.join(admin,"index"), lock=index+".lock";
    const scratch=await fs.mkdtemp(path.join(admin,"momentum-save-")), selected=path.join(scratch,"selected"), next=path.join(scratch,"next");
    const paths=req.paths.join("\u0000")+"\u0000";
    const run=async(args:string[],i?:string,input?:string)=>(await runGit(read.cwd,git,args,{index:i,input})).bytes.toString("utf8").trimEnd();
    try {
      const original=await indexFingerprint(index);
      await run(["read-tree",...(before.head ? [before.head] : ["--empty"])],selected);
      await run(["add","-A","--pathspec-from-file=-","--pathspec-file-nul"],selected,paths);
      const tree=await run(["write-tree"],selected);
      if(!OID.test(tree)) throw Error("GIT_INVALID_TREE");
      if(before.head && tree === (await read("rev-parse",before.head+"^{tree}")).trimEnd()) throw Error("GIT_NOTHING_TO_COMMIT");
      // commit-tree respects user identity; signing is explicitly requested if configured.
      const signing=await optionalGit(read("config","--type=bool","--get","commit.gpgsign"),1);
      const commit=await run(["commit-tree",tree,...(before.head ? ["-p",before.head] : []),...(signing==="true"?["-S"]:[]),"-F","-"],undefined,req.message+"\n");
      if(!OID.test(commit)) throw Error("GIT_INVALID_COMMIT");
      const exact = (await read("diff-tree","--root","--no-commit-id","--no-renames","--name-only","-r","-z",commit)).split("\u0000").filter(Boolean);
      const approved = new Set(req.paths);
      if(!exact.length || exact.some(p=>!approved.has(p))) throw Error("GIT_STALE");
      if(original) {
        await fs.copyFile(index,next);
        if(await indexFingerprint(next)!==original) throw Error("GIT_STALE");
      } else await run(["read-tree","--empty"],next);
      // This reset targets only the PRIVATE index in scratch, not HEAD, the actual index or user files.
      await run(["reset","-q","--no-refresh",commit,"--pathspec-from-file=-","--pathspec-file-nul"],next,paths);
      let lease;
      try {lease=await fs.open(lock,"wx",0o600);} catch(err){if(errorCode(err)==="EEXIST")throw Error("GIT_BUSY");throw err;}
      let keepLock=false;
      try {
        const verify=await snapshot(read);
        if(verify.revision!==before.revision) throw Error("GIT_STALE");
        const actual=await indexFingerprint(index);
        if(original!==actual) throw Error("GIT_STALE");
        if(actual) await lease.chmod((await fs.stat(index)).mode & 0o777);
        await lease.writeFile(createReadStream(next)); await lease.sync(); await lease.close(); lease=undefined;
        await assertWritable();
        const ref="refs/heads/"+before.branch, old=before.head || "0".repeat(commit.length);
        await run(["update-ref","-m","Momentum: save selected files",ref,commit,old]);
        try {await fs.rename(lock,index); keepLock=true;}
        catch(err) {
          // If the replacement fails, CAS back. Never reset any files or overwrite a newer branch.
          try {await run(["update-ref","-m","Momentum: failed index installation",ref,old,commit]);}
          catch {keepLock=true;throw Error("GIT_SAVE_REQUIRES_RECOVERY");}
          throw err;
        }
        return {commit};
      } finally {
        await lease?.close();
        if(!keepLock)await fs.rm(lock,{force:true});
      }
    } finally {await fs.rm(scratch,{recursive:true,force:true});}
}
