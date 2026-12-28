import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { sanitizeInheritedEnvironment } from "./permission/env-sanitizer";
import { HISTORY_LIMIT, HISTORY_PAGE, type HistoryBranch, type HistoryDetail, type HistoryFile, type HistoryFileDiff, type ProjectHistory } from "../../shared/project-history";

const execute = promisify(execFile);
const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const TOPLEVEL_CACHE_TTL_MS = 15_000;
const MAX_TOPLEVEL_CACHE = 64;
// 按规范化路径与 git 可执行文件短时缓存仓库根校验，减少连续 IPC 重复启动 rev-parse 进程。
const verifiedRoots = new Map<string, number>();

function isRootCached(key: string): boolean {
  const expires = verifiedRoots.get(key);
  if (!expires) return false;
  if (expires <= Date.now()) {
    verifiedRoots.delete(key);
    return false;
  }
  return true;
}

function cacheVerifiedRoot(key: string): void {
  verifiedRoots.delete(key);
  verifiedRoots.set(key, Date.now() + TOPLEVEL_CACHE_TTL_MS);
  if (verifiedRoots.size > MAX_TOPLEVEL_CACHE) {
    verifiedRoots.delete(verifiedRoots.keys().next().value!);
  }
}

export async function gitReadOnly(root: string, git: string) {
  const cwd = await realpath(root);
  const env = sanitizeInheritedEnvironment(process.env, { scope: "strict", stripUnsafeExecution: true });
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  const baseArgs = ["--no-pager", "--literal-pathspecs", "-c", "color.ui=false", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false"];
  const gitEnv = { ...env, GIT_OPTIONAL_LOCKS:"0", GIT_TERMINAL_PROMPT:"0", GIT_NO_LAZY_FETCH:"1", GIT_ALLOW_PROTOCOL:"" };
  const invoke = async (args: string[], input?: string) => {
    const task = execute(git, [...baseArgs, ...args], {
      cwd, env: gitEnv, encoding:"utf8", windowsHide:true, timeout:10000, maxBuffer:4*1024*1024,
    });
    if (input !== undefined) {
      // --stdin keeps even thousands of object names below Windows argv limits.
      task.child.stdin?.on("error", () => { /* Git exit status below is authoritative. */ });
      task.child.stdin?.end(input);
    }
    return (await task).stdout;
  };
  /** 流式读取前 maxBytes 字节后主动结束子进程，用于大提交/大文件降级避免爆 4MB 缓冲。 */
  const invokePrefix = (args: string[], maxBytes: number): Promise<{ stdout: string; truncated: boolean }> =>
    new Promise((resolve, reject) => {
      const child = spawn(git, [...baseArgs, ...args], {
        cwd, env: gitEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
      });
      const chunks: Buffer[] = [];
      let bytes = 0;
      let truncated = false;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill();
        reject(Error("Git command timed out"));
      }, 10000);
      timer.unref();
      child.stdout.on("data", (chunk: Buffer) => {
        if (truncated) return;
        const remain = maxBytes - bytes;
        if (chunk.length > remain) {
          if (remain > 0) chunks.push(chunk.subarray(0, remain));
          bytes = maxBytes;
          truncated = true;
          child.stdout.destroy();
          child.kill();
        } else {
          chunks.push(chunk);
          bytes += chunk.length;
        }
      });
      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (!truncated && code !== 0) {
          reject(Error(`Git exited with code ${code ?? "unknown"}`));
          return;
        }
        resolve({ stdout: Buffer.concat(chunks).toString("utf8"), truncated });
      });
    });
  const run = Object.assign((...args: string[]) => invoke(args), { withInput: invoke, readPrefix: invokePrefix, cwd });
  const cacheKey = JSON.stringify([cwd, git]);
  if (!isRootCached(cacheKey)) {
    const top = (await run("rev-parse", "--show-toplevel")).trimEnd();
    if (path.relative(cwd, await realpath(top))) throw Error("Open the repository root first");
    cacheVerifiedRoot(cacheKey);
  }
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

const HEX_PREFIX = /^[a-f0-9]{4,64}$/i;
export async function readProjectHistory(root: string, limit = HISTORY_PAGE, git = "git", skip = 0, tip?: string, query?: string): Promise<ProjectHistory> {
  if (!Number.isSafeInteger(skip) || skip < 0 || skip > 0x7fffffff) throw Error("Invalid history offset");
  if (tip !== undefined && (typeof tip !== "string" || !oid.test(tip))) throw Error("Invalid branch tip");
  if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_LIMIT) throw Error("Invalid history limit");
  const cleanQuery = typeof query === "string" ? query.trim() : "";
  if (cleanQuery.length > 200 || cleanQuery.includes("\0")) throw Error("Invalid history query");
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
  const revision = createHash("sha256").update([tip ?? [head,branch,refRows].join("\0"), cleanQuery].join("\0q:")).digest("hex");
  if (!roots.length) return {head,branch,revision,commits:[],hasMore:false};
  const parseCommits = (raw: string): Commits => {
    const fields = raw.split("\0"); if(fields.at(-1)==="") fields.pop();
    const out: Commits=[];
    for(let i=0;i+5<fields.length;i+=6) {
      const [id,parents,author,date,subject,refs] = fields.slice(i,i+6);
      if(!oid.test(id)) throw Error("Invalid Git history record");
      out.push({id,parents:parents.split(" ").filter(Boolean),author,date,subject,refs});
    }
    return out;
  };
  const load=async(start:number,count:number):Promise<Commits>=>{
    const buildArgs = (orderFlag: "--topo-order" | "--date-order") => {
      const args = ["log","--no-show-signature",orderFlag,"--decorate=short","-z",
        "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D","--max-count="+(count+1),"--skip="+start];
      if (cleanQuery) {
        if (cleanQuery.toLowerCase().startsWith("author:")) {
          const authorTerm = cleanQuery.slice(7).trim();
          if (authorTerm) args.push("--fixed-strings", "--regexp-ignore-case", "--author=" + authorTerm);
        } else {
          args.push("--fixed-strings", "--regexp-ignore-case", "--grep=" + cleanQuery);
        }
      }
      args.push("--stdin","--");
      return args;
    };
    let raw: string;
    try {
      raw = await run.withInput(buildArgs("--topo-order"), input+"\n");
    } catch (error) {
      // 无 commit-graph 的超大仓库在 --topo-order 下可能超时，降级为 --date-order 保证可用性。
      const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string };
      if (!err.killed && err.code !== "ETIMEDOUT") throw error;
      raw = await run.withInput(buildArgs("--date-order"), input+"\n");
    }
    const list = parseCommits(raw);
    // 若关键词像 SHA 前缀且第一页按 --grep 没命中，额外尝试精确解析该提交对象。
    if (cleanQuery && start === 0 && HEX_PREFIX.test(cleanQuery)) {
      const resolved = await optional(run("rev-parse", "--verify", "--quiet", cleanQuery + "^{commit}"), 1);
      if (resolved && oid.test(resolved) && !list.some(c => c.id === resolved)) {
        const single = await run("log", "--no-show-signature", "--decorate=short", "-z",
          "--format=%H%x00%P%x00%an%x00%aI%x00%s%x00%D", "-1", resolved, "--");
        const parsed = parseCommits(single);
        if (parsed.length) list.unshift(parsed[0]!);
      }
    }
    return list;
  };
  let commits:Commits;
  if(!tip && !cleanQuery && limit===HISTORY_PAGE && skip%HISTORY_PAGE===0){
    const start=Math.floor(skip/BLOCK_SIZE)*BLOCK_SIZE;
    try{
      // revision 已包含全部 ref 与 HEAD 的哈希，未变化时直接复用缓存块。
      const block=await historyBlocks.read(JSON.stringify([run.cwd,git]),revision,start,false,()=>load(start,BLOCK_SIZE));
      commits=block.slice(skip-start,skip-start+limit+1);
    } catch(error) {
      // An oversized block must not prevent accessing a formerly valid page.
      if((error as NodeJS.ErrnoException).code!=="ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
      commits=await load(skip,limit);
    }
  } else commits=await load(skip,limit);
  return {head,branch,revision,commits:commits.slice(0,limit),hasMore:commits.length>limit};
}

function parseNumstatRecords(records: string[]): HistoryFile[] {
  return records.map(line => {
    const a = line.indexOf("\t"), b = line.indexOf("\t", a + 1);
    if (a < 0 || b < 0) throw Error("Invalid Git file record");
    const count = (s: string) => s === "-" ? null : Number(s);
    return { path: line.slice(b + 1), added: count(line.slice(0, a)), removed: count(line.slice(a + 1, b)) };
  });
}

/** Compare a merge to its first parent; no external diff, textconv, pager or rename helpers. */
export async function readHistoryDetail(root: string, id: string, git = "git"): Promise<HistoryDetail> {
  if(typeof id!=="string" || !oid.test(id)) throw Error("Invalid commit id");
  const run=await gitReadOnly(root,git);
  const header=id+"\0\0";
  const numstatArgs=["show","--first-parent","--diff-merges=first-parent","-1","--format=%H%x00",
    "--root","--no-ext-diff","--no-textconv","--no-renames","--numstat","-z",id+"^{commit}","--"];
  try {
    // The commit header enforces exact object identity (annotated tags, trees
    // and blobs are not commits). first-parent diff is relative to the merge's
    // first parent, not a combined diff, and --root includes initial files.
    const output=await run(...numstatArgs);
    if (!output.startsWith(header)) throw Error("Not a commit");
    const raw=output.slice(header.length).replace(/^\n/,"");
    const records=raw.split("\0").filter(Boolean);
    return {files:parseNumstatRecords(records.slice(0,240)),total:records.length};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
    // 万级文件提交触发 4MB 上限时降级：用 shortstat 拿真实总数，流式截取前 240 条明细。
    const [shortOut, prefix] = await Promise.all([
      run("show","--first-parent","--diff-merges=first-parent","-1","--format=%H%x00",
        "--root","--no-ext-diff","--no-textconv","--no-renames","--shortstat",id+"^{commit}","--"),
      run.readPrefix(numstatArgs, 256 * 1024),
    ]);
    if (!shortOut.startsWith(header) || !prefix.stdout.startsWith(header)) throw Error("Not a commit");
    const shortMatch = /(\d+)\s+files?\s+changed/i.exec(shortOut.slice(header.length));
    const raw = prefix.stdout.slice(header.length).replace(/^\n/, "");
    const parts = raw.split("\0");
    if (prefix.truncated) parts.pop(); // 丢弃可能被截断的最后一条不完整记录
    const records = parts.filter(Boolean);
    const files = parseNumstatRecords(records.slice(0, 240));
    const total = Math.max(shortMatch ? Number(shortMatch[1]) : 0, files.length);
    return { files, total };
  }
}

const MAX_FILE_DIFF_BYTES = 160 * 1024;
/** 读取单个提交中指定文件的只读补丁，限制输出体积并识别二进制文件。 */
export async function readHistoryFileDiff(root: string, id: string, filePath: string, git = "git"): Promise<HistoryFileDiff> {
  if (typeof id !== "string" || !oid.test(id)) throw Error("Invalid commit id");
  if (typeof filePath !== "string" || !filePath || filePath.length > 4096 || filePath.includes("\0")) {
    throw Error("Invalid file path");
  }
  const run = await gitReadOnly(root, git);
  const header = id + "\0";
  const args = [
    "show", "--first-parent", "--diff-merges=first-parent", "-1", "--format=%H%x00",
    "--root", "--no-ext-diff", "--no-textconv", "--no-renames", "--patch", "--unified=3",
    id + "^{commit}", "--", filePath,
  ];
  let stdout = "";
  let truncated = false;
  try {
    stdout = await run(...args);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw error;
    const prefix = await run.readPrefix(args, MAX_FILE_DIFF_BYTES + header.length);
    stdout = prefix.stdout;
    truncated = prefix.truncated;
  }
  if (!stdout.startsWith(header)) throw Error("Not a commit");
  let patch = stdout.slice(header.length).replace(/^\r?\n/, "");
  if (/^(?:Binary files .* differ|GIT binary patch)$/m.test(patch)) {
    return { path: filePath, patch: "", binary: true, truncated: false };
  }
  if (Buffer.byteLength(patch, "utf8") > MAX_FILE_DIFF_BYTES) {
    patch = Buffer.from(patch, "utf8").subarray(0, MAX_FILE_DIFF_BYTES).toString("utf8");
    const lastNl = patch.lastIndexOf("\n");
    if (lastNl > 0) patch = patch.slice(0, lastNl);
    truncated = true;
  }
  return { path: filePath, patch, binary: false, truncated };
}
