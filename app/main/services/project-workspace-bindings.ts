import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { emHome } from "../utils/paths";
import { isSafeSessionId } from "../../shared/session-id";
import { existingWorkspacePath } from "./history-workspaces";
import { ensureGitBinary } from "./windows-toolchain";

/** Kept outside the repository: editing a checkout must not redirect an agent's tools. */
function metadata(id:string) {
  if(typeof id!=="string" || !isSafeSessionId(id)) throw Error("Invalid session");
  return path.join(emHome(),"workspace-bindings",createHash("sha256").update(id).digest("hex")+".json");
}
interface Binding { root:string;key:string;directory:string;branch:string|null;deleted?:boolean }
export function getSessionWorkspaceBinding(id:string):Binding|null {
  let raw:string;try{raw=fs.readFileSync(metadata(id),"utf8")}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return null;throw e}
  const v=JSON.parse(raw) as Binding;
  if(v?.deleted)throw Error("Conversation was deleted");
  if(!v||typeof v.root!=="string"||!path.isAbsolute(v.root)||!/^[a-f0-9]{64}$/.test(v.key)||typeof v.directory!=="string"||!path.isAbsolute(v.directory))throw Error("Invalid conversation workspace");
  return v;
}
export function readWorkspaceBinding(root:string,id?:string|null):Binding|null {
  const v=id ? getSessionWorkspaceBinding(id) : null;
  if(v&&path.relative(path.resolve(root),v.root)!=="")throw Error("Invalid conversation workspace");
  return v;
}
export function bindWorkspace(root:string,id:string,key:string,directory:string,branch:string|null) {
  if(!/^[a-f0-9]{64}$/.test(key))throw Error("Invalid workspace");
  const file=metadata(id);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const row:Binding={root:path.resolve(root),key,directory,branch};
  try{fs.writeFileSync(file,JSON.stringify(row),{flag:"wx",mode:0o600})}catch(e){if((e as NodeJS.ErrnoException).code!=="EEXIST"||readWorkspaceBinding(root,id)?.key!==key)throw e}
}
export async function resolveSessionWorkspacePath(root:string,id?:string|null,git?:string) {
  const row=readWorkspaceBinding(root,id);
  return row ? existingWorkspacePath(root,row.key,git || await ensureGitBinary() || "git") : root;
}

/** Only our own small registry, never walk project files or Git history. */
export async function workspaceLinkCount(root:string,key:string){
  const directory=path.join(emHome(),"workspace-bindings");
  let names:string[];try{names=await fs.promises.readdir(directory)}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return 0;throw e}
  let count=0;for(const n of names){if(!/^[a-f0-9]{64}\.json$/.test(n))continue;
    const row=JSON.parse(await fs.promises.readFile(path.join(directory,n),"utf8")) as Binding;
    if(!row.deleted&&row.key===key && !path.relative(row.root,root))count++;
  }return count;
}
export function forgetWorkspaceBinding(root:string,id:string){
  const row=readWorkspaceBinding(root,id);if(row)fs.writeFileSync(metadata(id),JSON.stringify({...row,deleted:true}),{mode:0o600});
}
