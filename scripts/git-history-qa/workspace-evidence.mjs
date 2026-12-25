// Offline integration: production React, styles, preload, IPC and Git. Only the turn metadata is illustrative.
import {build as esbuild} from "esbuild";
import {build as vite} from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync,spawnSync} from "node:child_process";
import electron from "electron";
const here=import.meta.dirname, root=path.resolve(here,"../.."), dir=fs.mkdtempSync(path.join(os.tmpdir(),"momentum-workspace-qa-")), repo=path.join(dir,"repo");
console.log("Artifacts: "+dir);
fs.mkdirSync(repo);
const env={...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:path.join(dir,"no-global-config")};
delete env.ELECTRON_RUN_AS_NODE;
const git=(...args)=>execFileSync("git",args,{cwd:repo,env,windowsHide:true,encoding:"utf8"}).trim();
const write=(name,content)=>fs.writeFileSync(path.join(repo,name),content+"\n");
git("init","-q","-b","main");git("config","user.name","Momentum QA");git("config","user.email","qa@example.invalid");
git("config","core.autocrlf","false");git("config","commit.gpgSign","false");
write("layout.ts",'export const layout = "compact";');write("draft.md","original");
git("add",".");git("commit","-qm","Initial fixture");write("layout.ts",'export const layout = "wide";');
write("draft.md","staged independently");git("add","draft.md");write("draft.md","still editing");write("notes.txt","untracked");
git("branch","design");git("worktree","add","-qb","layout-review",path.join(dir,"review"),"main");
for (const [entry,out] of [["app/preload/index.ts","preload.cjs"],["app/main/services/project-history-ipc.ts","history.cjs"],["app/main/services/project-workspace-lifecycle.ts","workspace.cjs"],["app/main/services/project-workspace-bindings.ts","binding.cjs"]]) {
 await esbuild({absWorkingDir:root,entryPoints:[entry],outfile:path.join(dir,out),bundle:true,platform:"node",format:"cjs",external:["electron"],define:{"__MOMENTUM_LITE__":"false"},logLevel:"warning"});
}
await vite({configFile:false,root,logLevel:"warn",base:"./",plugins:[react(),tailwind()],resolve:{alias:{"@shared":path.join(root,"app/shared"),"@":path.join(root,"app/renderer/src")}},
 define:{"process.env.NODE_ENV":JSON.stringify("production"),"__MOMENTUM_LITE__":"false"},
 build:{outDir:dir,emptyOutDir:false,reportCompressedSize:false,minify:false,lib:{entry:path.join(here,"workspace-entry.tsx"),name:"WorkspaceFixture",formats:["iife"],fileName:()=>"preview.js",cssFileName:"preview"}}});
fs.writeFileSync(path.join(dir,"index.html"),'<!doctype html><html data-theme="dark" lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="preview.css"></head><body><div id="root"></div><script src="preview.js"></script></body></html>');
const run=spawnSync(electron,[path.join(here,"workspace-host.cjs"),dir],{stdio:"inherit",env,windowsHide:true,timeout:90000});
process.exitCode=run.status??1;
