// Read existing and new runs without modifying earlier reports or benchmark samples.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
const dir=process.argv[2];
if (!dir) throw Error("Pass the isolated benchmark directory.");
const read=p=>JSON.parse(fs.readFileSync(p,"utf8").replace(/^\uFEFF/,""));
const q=(values,p)=>{const a=values.filter(Number.isFinite).sort((a,b)=>a-b);return a.length?+a[Math.ceil(a.length*p)-1].toFixed(2):null};
const variants=["optimized","optimized-recheck","workbench-v2"];
const rows=[];
for (const branches of [100,200]) for (const variant of variants) {
 const root=path.join(dir,variant), raw=path.join(root,branches+"-raw.json"), job=path.join(root,branches+"-job.json");
 if (!fs.existsSync(raw)||!fs.existsSync(job)) {if (variant==="optimized-recheck")continue;throw Error("Missing complete "+variant+" "+branches+" data");}
 const run=read(raw), cap=read(job), s=run.stats;
 assert.equal(cap.exitCode,0);assert.equal(cap.limitBytes,1024*1048576);assert.equal(s.length,3);
 assert.equal(run.fixture.branches,branches);assert.equal(run.fixture.distinctTips,branches);
 const renderer=s.flatMap(x=>x.memory).flatMap(x=>x.processes).filter(p=>p.role==="renderer");
 rows.push({branches,commits:run.fixture.commits,distinctTips:run.fixture.distinctTips,changedFiles:run.fixture.changedPaths,variant,rounds:s.length,
  oldSpaceMiB:s[0].v8OldSpaceBudgetMiB,jobLimitMiB:cap.limitBytes/1048576,jobPeakCommitMiB:q([cap.peakCommitBytes/1048576],1),jobTotalProcesses:cap.jobProcesses,
  firstPageRafSamples:s.reduce((sum,x)=>sum+x.firstFrames.intervals.length,0),firstPageRafP95Ms:q(s.flatMap(x=>x.firstFrames.intervals),.95),
  firstPageLongTasks:s.map(x=>x.firstFrames.long.length),firstPageSurfaceCommits:s.map(x=>x.firstFrames.surfaceUpdates),
  openMs:s.map(x=>+x.openMs.toFixed(2)),openP50Ms:q(s.map(x=>x.openMs),.5),
  pageSamples:s.reduce((sum,x)=>sum+x.pageMs.length,0),pageP50Ms:q(s.flatMap(x=>x.pageMs),.5),pageP95Ms:q(s.flatMap(x=>x.pageMs),.95),
  zoomNextFrameP95Ms:q(s.flatMap(x=>x.firstFrames.zoom),.95),rendererPeakWSetMaxMiB:q(renderer.map(p=>p.peakWorkingSetKiB/1024),1),
  jsHeapObservedMaxMiB:q(s.flatMap(x=>x.memory).map(x=>x.jsUsedBytes/1048576),1),
  initialDom:s[0].initial.dom,deepDom:s[0].deep.dom,historyBytes:s.map(x=>x.historyBytes),
  showBeyond384:s.every(x=>x.beyond),searchLocated:s.every(x=>x.branchLocated),narrowOverflow:s.some(x=>x.narrowOverflow),errors:run.errors});
}
const report={method:"Same Windows host and disposable Git fixtures; actual production React GitHistory, preload and Git IPC; 3 test windows per case; 300 requestAnimationFrame intervals per case. 1 GiB Windows Job Object aggregate committed-memory limit on test worker and descendants; V8 old-space 96 MiB. Offscreen software rendering, not physical display FPS or whole-device 2 GiB certification. Optimized is prior run; optimized-recheck is the original optimized bundle copied and remeasured; workbench-v2 is the final integrated implementation. Workspace and merge changes are present but no write operations are timed. The fixture has a fixed project authorization and has-git gate, so does not time full application startup. Other short-running developer checks occurred on the same host; no exclusive CPU claim.",environment:read(path.join(dir,"workbench-v2","200-raw.json")).environment,rows};
fs.writeFileSync(path.join(dir,"workbench-v2","comparison.json"),JSON.stringify(report,null,2));console.log(JSON.stringify(rows,null,2));
