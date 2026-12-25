// Offline integration: production React, styles, preload, IPC and Git. No user project or external provider is accessed.
import {build as esbuild} from "esbuild";
import {build as vite} from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync,spawnSync} from "node:child_process";
import electron from "electron";
const here=import.meta.dirname, root=path.resolve(here,"../.."), dir=fs.mkdtempSync(path.join(os.tmpdir(),"momentum-merge-qa-")), repo=path.join(dir,"repo");
console.log("Artifacts: "+dir);
fs.mkdirSync(repo);
const env={...process.env,GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:path.join(dir,"no-global-config")};
delete env.ELECTRON_RUN_AS_NODE;
const git=(...args)=>execFileSync("git",args,{cwd:repo,env,windowsHide:true,encoding:"utf8"}).trim();
const write=(name,content)=>fs.writeFileSync(path.join(repo,name),content+"\n");
git("init","-q","-b","main");git("config","user.name","Momentum QA");git("config","user.email","qa@example.invalid");
git("config","core.autocrlf","false");git("config","commit.gpgSign","false");
write("panel.ts",'export const title = "版本历史";');
git("add",".");git("commit","-qm","建立版本面板");
git("worktree","add","-q","-b","qa/external",path.join(dir,"external-checkout"),"HEAD");git("branch","qa/linear");git("branch","qa/merge-commit");
git("switch","-qc","feature/guide");write("panel.ts",'export const title = "图谱指南";');write("guide.md","标记说明");
git("add",".");git("commit","-qm","补充图谱指南");git("switch","-q","main");
write("panel.ts",'export const title = "横向版本图谱";');git("add",".");git("commit","-qm","调整图谱标题");
for (const [entry,out] of [["app/preload/index.ts","preload.cjs"],["app/main/services/project-history-ipc.ts","history.cjs"],["app/main/services/git-merge-ipc.ts","merge.cjs"],["app/main/services/git-commit-ipc.ts","commit.cjs"],["app/main/services/project-workspace-lifecycle.ts","lifecycle.cjs"]]) {
 await esbuild({absWorkingDir:root,entryPoints:[entry],outfile:path.join(dir,out),bundle:true,platform:"node",format:"cjs",external:["electron"],logLevel:"warning"});
}
await vite({configFile:false,root,logLevel:"warn",base:"./",plugins:[react(),tailwind()],resolve:{alias:{"@shared":path.join(root,"app/shared"),"@":path.join(root,"app/renderer/src")}},
 define:{"process.env.NODE_ENV":JSON.stringify("production"),"__MOMENTUM_LITE__":"false"},
 build:{outDir:dir,emptyOutDir:false,reportCompressedSize:false,minify:false,lib:{entry:path.join(here,"merge-entry.tsx"),name:"MergeFixture",formats:["iife"],fileName:()=>"preview.js",cssFileName:"preview"},rollupOptions:{output:{inlineDynamicImports:true}}}});
fs.writeFileSync(path.join(dir,"index.html"),'<!doctype html><html class="dark" data-theme="dark" lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="preview.css"></head><body><div id="root"></div><script src="preview.js"></script></body></html>');
const run=spawnSync(electron,[path.join(here,"merge-host.cjs"),dir],{stdio:"inherit",env,windowsHide:true,timeout:140000});
if(run.error)console.error(run.error);for(const name of ['failure.log','progress.log'])if(run.status!==0&&fs.existsSync(path.join(dir,name)))console.log(fs.readFileSync(path.join(dir,name),'utf8'));console.log({status:run.status,signal:run.signal});if(run.status===0){for(const name of ['preview.css','preview.js','preload.cjs','history.cjs','merge.cjs','commit.cjs','lifecycle.cjs'])fs.rmSync(path.join(dir,name),{force:true});}
process.exitCode=run.status??1;