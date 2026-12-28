import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { GitCommitDiff, GitCommitFile, GitCommitRequest, GitCommitResult, GitCommitSelection, GitCommitSnapshot } from "../../shared/git-commit";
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
async function statusFiles(read: Reader, untracked: "all" | "no" = "all"): Promise<Array<Omit<GitCommitFile, "revision"> & { stagedEntry: string }>> {
  const text = await read("status", "--porcelain=v2", "-z", "--no-renames", `--untracked-files=${untracked}`, "--ignore-submodules=none");
  const records = text.split("\u0000"); records.pop();
  if (records.length > MAX_FILES) throw Error("GIT_TOO_LARGE");
  return records.map(record => {
    const type = record[0];
    const fields = type === "1" ? 8 : type === "u" ? 10 : type === "?" ? 1 : 0;
    const header = record.split(" ", fields);
    if (!fields || header.length !== fields) throw Error("GIT_INVALID_STATUS");
    const name = record.slice(header.join(" ").length + 1);
    const [x, y] = header[1] ?? "??", change = x === "." ? y : x;
    const reason = !validPath(name) ? "GIT_UNSUPPORTED_PATH" : type === "u" ? "GIT_CONFLICT" :
      type === "1" && x !== "." && y !== "." ? "GIT_PARTIAL_STAGE" : null;
    return {path:name, index:x, worktree:y, stagedEntry:type === "1" ? `${header[4]}:${header[7]}` : "",
      status: type === "u" ? "conflict" : type === "?" ? "untracked" : change === "A" ? "added" :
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
export async function gitOperationInProgress(admin: string) {
  const names = ["MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD","rebase-apply","rebase-merge","sequencer","BISECT_START"];
  const found = await Promise.all(names.map(async name => {
    try { await fs.lstat(path.join(admin,name)); return true; }
    catch (err) { if (errorCode(err) === "ENOENT") return false; throw err; }
  }));
  return found.some(Boolean);
}
const fingerprint = (state: unknown) => createHash("sha256").update(JSON.stringify(state)).digest("hex");
async function snapshot(read: Reader, paths?: ReadonlySet<string>): Promise<GitCommitSnapshot> {
  const [head, ref, admin, status] = await Promise.all([
    optionalGit(read("rev-parse","--verify","--quiet","HEAD^{commit}"),1),
    optionalGit(read("symbolic-ref","-q","HEAD"),1), realGitAdmin(read), statusFiles(read),
  ]);
  const branch = ref?.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : null;
  if (head !== null && !OID.test(head)) throw Error("GIT_INVALID_HEAD");
  const blockedReason = !branch ? "GIT_DETACHED" : (await gitOperationInProgress(admin)) || status.some(f => f.status === "conflict") ? "GIT_IN_PROGRESS" : null;
  const files: GitCommitFile[] = [];
  const candidates = paths ? status.filter(file => paths.has(file.path)) : status;
  if (paths) {
    // Replacing a directory with a file (or vice versa) must not discard unselected staged entries.
    const key = (name: string) => process.platform === "win32" ? name.toLowerCase() : name;
    const selected = [...paths].map(key);
    if (status.some(file => file.index !== "." && file.index !== "?" && !paths.has(file.path) &&
      selected.some(name => name.startsWith(key(file.path) + "/") || key(file.path).startsWith(name + "/")))) {
      throw Error("GIT_UNSELECTABLE");
    }
  }
  for (let i = 0; i < candidates.length; i += 16) {
    const details = await Promise.all(candidates.slice(i,i+16).map(async ({ stagedEntry, ...file }) => {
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
      const revision = fingerprint([file.path,file.index,file.worktree,file.reason,stagedEntry,state]);
      return { ...file, revision };
    }));
    files.push(...details);
  }
  return {head,branch,files,revision:fingerprint([read.cwd,admin,head,branch,blockedReason]),blockedReason};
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
type FileRevision = GitCommitRequest["files"][number];
function isFileRevision(value: unknown): value is FileRevision {
  if (!value || typeof value !== "object") return false;
  const file = value as Partial<FileRevision>;
  return typeof file.path === "string" && validPath(file.path) && typeof file.revision === "string" && HASH.test(file.revision);
}
export async function readGitCommitDiff(root: string, requested: unknown, revision: unknown, git = "git"): Promise<GitCommitDiff> {
  if (!isFileRevision(requested) || typeof revision !== "string" || !HASH.test(revision)) throw Error("GIT_INVALID_REQUEST");
  const name = requested.path;
  const read=await gitReadOnly(root,git), state=await snapshot(read,new Set([name]));
  const file=state.files[0];
  if (state.revision !== revision || file?.revision !== requested.revision) throw Error("GIT_STALE");
  if (file.reason === "GIT_UNSUPPORTED_PATH" || file.reason === "GIT_SUBMODULE") throw Error("GIT_UNSELECTABLE");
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
  return readTrackedDiff(read, git, file, state.head);
}
function readTrackedDiff(read: Reader, git: string, file: GitCommitFile, head: string | null, onlyChanges = false) {
  const args=["diff","--no-color","--no-renames","--no-ext-diff","--no-textconv"];
  if (onlyChanges) args.push("--unified=0");
  const base=head ? [head] : ["--cached"];
  return runGit(read.cwd,git,[...args,...base,"--",file.path],{diff:true})
    .then(result => preview(file.path,result.bytes,result.truncated));
}
function validateSelection(value: unknown): GitCommitSelection {
  if (!value || typeof value!=="object") throw Error("GIT_INVALID_REQUEST");
  const r=value as Partial<GitCommitSelection>;
  if (typeof r.revision!=="string" || !HASH.test(r.revision) || !Array.isArray(r.files) || !r.files.length ||
      r.files.length>MAX_SELECTION || ![...r.files].every(isFileRevision) || new Set(r.files.map(file => file.path)).size!==r.files.length)
    throw Error("GIT_INVALID_REQUEST");
  return {revision:r.revision,files:r.files.map(({path,revision})=>({path,revision}))};
}
function validate(value: unknown): GitCommitRequest {
  const selection = validateSelection(value);
  const { message } = value as Partial<GitCommitRequest>;
  if (typeof message!=="string" || !message.trim() || message.includes("\u0000") || Buffer.byteLength(message)>8192)
    throw Error("GIT_INVALID_REQUEST");
  return { ...selection, message: message.trim() };
}
function selectionCheck(read: Reader, selection: GitCommitSelection) {
  const approved = new Map(selection.files.map(file => [file.path, file.revision]));
  const paths = new Set(approved.keys());
  return async () => {
    const state = await snapshot(read, paths);
    if (state.blockedReason) throw Error(state.blockedReason);
    if (state.revision !== selection.revision || state.files.length !== approved.size ||
        state.files.some(file => file.revision !== approved.get(file.path))) throw Error("GIT_STALE");
    if (state.files.some(file => !file.selectable)) throw Error("GIT_UNSELECTABLE");
    return state;
  };
}

// Never include content of likely credential files, even if someone stages one by mistake.
const credentialPath = /(?:^|[\\/])(?:\.(?:env(?:\.[^\\/]*)?|ssh|aws|gnupg)|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.[^\\/]*)?)(?:[\\/]|$)|\.(?:key|pem|p12|pfx|jks)$/i;
export async function readGitCommitContext(root: string, requested: unknown, signal: AbortSignal, git = "git") {
  const selection = validateSelection(requested);
  signal.throwIfAborted();
  const read = await gitReadOnly(root,git), check = selectionCheck(read, selection);
  const state = await check();
  const files = state.files.filter(file => !credentialPath.test(file.path));
  const entries = files.slice(0,32).map(file => ({ path: file.path.slice(0,240), status: file.status }));
  const samples: { path: string; changes: string }[] = [];
  for (const file of files.slice(0,32).filter(file => file.status !== "untracked").slice(0,8)) {
    signal.throwIfAborted();
    const { text } = await readTrackedDiff(read,git,file,state.head,true);
    const start = text.indexOf("\n@@ ");
    if (start < 0) continue;
    // Use changed lines only; omit hunk headings and all unchanged context.
    const changes = text.slice(start).split("\n").filter(line => /^[+-]/.test(line)).join("\n").slice(0,900);
    if (changes) samples.push({ path: file.path.slice(0,240), changes });
  }
  await check();
  signal.throwIfAborted();
  return { data: { files: entries, samples, omittedFiles: state.files.length - entries.length }, check };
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
    const read=await gitReadOnly(root,git), checkSelection=selectionCheck(read,req);
    const approved = new Set(req.files.map(file => file.path));
    const before=await checkSelection();
    await assertCommitPolicy(read);
    const admin=await realGitAdmin(read), index=path.join(admin,"index"), lock=index+".lock";
    const scratch=await fs.mkdtemp(path.join(admin,"momentum-save-")), selected=path.join(scratch,"selected"), next=path.join(scratch,"next");
    const paths=[...approved.keys()].join("\u0000")+"\u0000";
    const run=async(args:string[],i?:string,input?:string)=>(await runGit(read.cwd,git,args,{index:i,input})).bytes.toString("utf8").trimEnd();
    try {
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
      if(!exact.length || exact.some(p=>!approved.has(p))) throw Error("GIT_STALE");
      let lease;
      try {lease=await fs.open(lock,"wx",0o600);} catch(err){if(errorCode(err)==="EEXIST")throw Error("GIT_BUSY");throw err;}
      let keepLock=false;
      try {
        // Copy the current index under its lock so unrelated staging made during review survives.
        const original=await indexFingerprint(index);
        if(original) {
          await fs.copyFile(index,next);
          if(await indexFingerprint(next)!==original) throw Error("GIT_STALE");
          await lease.chmod((await fs.stat(index)).mode & 0o777);
        } else await run(["read-tree","--empty"],next);
        // Reset only the selected entries in the private index, never working files.
        await run(["reset","-q","--no-refresh",commit,"--pathspec-from-file=-","--pathspec-file-nul"],next,paths);
        await lease.writeFile(createReadStream(next)); await lease.sync(); await lease.close(); lease=undefined;
        await assertWritable();
        await checkSelection();
        if(await indexFingerprint(index)!==original) throw Error("GIT_STALE");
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
