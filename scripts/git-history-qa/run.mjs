// node scripts/git-history-qa/run.mjs  |  small disposable repo; never touches the open user's project.
import { build } from "esbuild";
import { mkdirSync,writeFileSync,mkdtempSync,readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";import os from "node:os";import electron from "electron";
const root=path.resolve(import.meta.dirname,"../.."), dir=mkdtempSync(path.join(os.tmpdir(),"momentum-git-qa-")),repo=path.join(dir,"repo");
mkdirSync(repo);
const git=(...args)=>{const r=spawnSync("git",["-c","user.name=Momentum QA","-c","user.email=qa@example.invalid","-c","commit.gpgSign=false","-c","core.hooksPath="+path.join(dir,"unused"),...args],{cwd:repo,encoding:"utf8",windowsHide:true});
 if(r.status!==0)throw Error(r.stderr||String(r.error))};
git("init","-q","-b","main");
let n=0;
function add(file,title){writeFileSync(path.join(repo,file),title+"\n");git("add","--",file);git("commit","-qm",title,"--date=2026-12-14T10:0"+n+++":00+08:00");}
add("README.md","建立工作区");add("index.ts","接入项目导航");git("switch","-qc","feature/graph");
add("graph.ts","绘制版本时间线");add("lanes.ts","区分支线与合并");
git("switch","-q","main");add("tokens.css","统一颜色与间距");add("toolbar.ts","优化工具栏");
git("merge","--no-ff","-qm","合并横向版本图谱","feature/graph");
const shared=path.join(dir,"Design studio"), detached=path.join(dir,"Review copy");
git("worktree","add","-q","-b","design/layout",shared,"HEAD");
writeFileSync(path.join(shared,"draft.md"),"Local changes for preview only\n");
git("worktree","add","-q","--detach",detached,"feature/graph");
git("-C",detached,"commit","--allow-empty","-qm","Detached QA checkpoint");
git("worktree","lock",detached);
const common={bundle:true,logLevel:"warning",absWorkingDir:root};const app=path.join(root,"app");
await build({...common,entryPoints:[path.join(import.meta.dirname,"read-api.ts")],outfile:path.join(dir,"history-ipc.cjs"),platform:"node",format:"cjs",external:["electron"]});
await build({...common,entryPoints:[path.join(app,"preload/index.ts")],outfile:path.join(dir,"preload.cjs"),platform:"node",format:"cjs",external:["electron"]});
await build({...common,entryPoints:[path.join(import.meta.dirname,"preview.tsx")],outfile:path.join(dir,"preview.js"),platform:"browser",format:"iife",jsx:"automatic",alias:{"@shared":path.join(app,"shared")},define:{"process.env.NODE_ENV":'"production"'}});
// Use production dark-theme variables from the renderer, with only the fixture page and modal placement styled here.
const sheet=readFileSync(path.join(app,"renderer/src/index.css"),"utf8");
const theme=sheet.match(/(?:\.dark|:root\[data-theme=["']dark["']\])[^{]*\{[^}]*--color-surface:\s*#1b1b1b[^}]*\}/s)?.[0]??"";
writeFileSync(path.join(dir,"index.html"),'<!doctype html><html class="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="./preview.css"><style>'+theme+'*{box-sizing:border-box}body{background:#18181b;color:#e8e8ee;font:14px system-ui,sans-serif;margin:0}.gh-overlay{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}.gh-dialog{--gh-bg:#202025;--gh-text:#eeeef3;--gh-muted:#acacbc;--gh-line:#3c3c47;--gh-violet:#af93ff}button{font:inherit}#root{padding:24px}#root button{background:transparent;color:#aaa;border:none}</style></head><body><main id="root"></main><script src="preview.js"></script></body></html>');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
console.log("Artifacts: "+dir);
const e=spawnSync(electron,[path.join(import.meta.dirname,"host.cjs"),dir],{env,windowsHide:true,stdio:"inherit",timeout:60000});
process.exitCode=e.status??1;
