// Isolated production-component Electron visual evidence; no installs.
import {build} from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import electron from "electron";
const here=import.meta.dirname,root=path.resolve(here,"../.."),dir=fs.mkdtempSync(path.join(os.tmpdir(),"momentum-fluid-frost-"));
console.log("Artifacts: "+dir);
await build({configFile:false,root,logLevel:"warn",base:"./",plugins:[react(),tailwind()],resolve:{alias:{"@":path.join(root,"app/renderer/src"),"@shared":path.join(root,"app/shared")}},define:{"process.env.NODE_ENV":JSON.stringify("production"),"__MOMENTUM_LITE__":"false"},build:{outDir:dir,emptyOutDir:false,reportCompressedSize:false,minify:false,lib:{entry:path.join(here,"fixture.tsx"),name:"FluidFrostFixture",formats:["iife"],fileName:()=>"preview.js",cssFileName:"preview"}}});
fs.writeFileSync(path.join(dir,"index.html"),'<!doctype html><html data-theme="dark" lang="zh-CN"><head><meta charset="utf-8"><link rel="stylesheet" href="preview.css"></head><body><div id="root"></div><script src="preview.js"></script></body></html>');
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
const r=spawnSync(electron,[path.join(here,"host.cjs"),dir],{stdio:"inherit",env,windowsHide:true,timeout:90000});
process.exitCode=r.status??1;
