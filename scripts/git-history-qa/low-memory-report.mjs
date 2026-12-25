// Run after scale.mjs and (on Windows) low-memory-job.ps1; never infer whole-machine usage.
import fs from 'node:fs';
import path from 'node:path';
const dir=process.argv[2];
if(!dir)throw Error('Pass the isolated benchmark directory');
const quantile=(xs,p)=>{const a=xs.filter(Number.isFinite).sort((x,y)=>x-y);return a.length?+a[Math.ceil(a.length*p)-1].toFixed(2):null};
const read=(f)=>JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,''));
const rows=[];
for(const size of [100,200])for(const variant of ['baseline','optimized']){
 const root=path.join(dir,variant),run=read(path.join(root,size+'-raw.json')),s=run.stats;
 const jobFile=path.join(root,size+'-job.json'),job=fs.existsSync(jobFile)?read(jobFile):null;
 if(job&&job.exitCode!==0)throw Error('Invalid or incomplete Job run: '+jobFile);
 const renderer=s.flatMap(x=>x.memory).flatMap(x=>x.processes).filter(p=>p.role==='renderer');
 rows.push({branches:size,commits:run.fixture.commits,distinctTips:run.fixture.distinctTips,changedFiles:run.fixture.changedPaths,variant,rounds:s.length,
  oldSpaceMiB:s[0].v8OldSpaceBudgetMiB,jobLimitMiB:job&&job.limitBytes/1048576,jobPeakCommitMiB:job&&+(job.peakCommitBytes/1048576).toFixed(1),jobTotalProcesses:job?.jobProcesses??null,
  firstPageRafSamples:s.reduce((sum,x)=>sum+x.firstFrames.intervals.length,0),firstPageRafP95Ms:quantile(s.flatMap(x=>x.firstFrames.intervals),.95),firstPageLongTasks:s.map(x=>x.firstFrames.long.length),
  firstPageSurfaceCommits:s.map(x=>x.firstFrames.surfaceUpdates),openP50Ms:quantile(s.map(x=>x.openMs),.5),pageP50Ms:quantile(s.flatMap(x=>x.pageMs),.5),zoomNextFrameP95Ms:quantile(s.flatMap(x=>x.firstFrames.zoom),.95),
  rendererPeakWSetMaxMiB:quantile(renderer.map(p=>p.peakWorkingSetKiB/1024),1),jsHeapObservedMaxMiB:quantile(s.flatMap(x=>x.memory).map(x=>x.jsUsedBytes/1048576),1),
  initialDom:s[0].initial.dom,deepDom:s[0].deep.dom,showBeyond384:s.every(x=>x.beyond),searchLocated:s.every(x=>x.branchLocated),narrowOverflow:s.some(x=>x.narrowOverflow),errors:run.errors,
  zoomAnchorErrorPx:s[0].zoomAnchor?.error??null,panZoomGitCalls:s[0].panZoomIpc??null,nativeMouseDragPx:s[0].nativeDragDelta??null
 });
}
const report={method:'Windows; offline Electron production GitHistory via version history button, real preload, Git IPC and disposable Git repositories; software-rendered test window, not the complete running application. Three windows per configuration; synthetic 100-frame pan/zoom sequence. Heap is sampled, not system-wide. Job measures aggregate committed memory of QA worker+descendants, not physical RAM.',environment:read(path.join(dir,'optimized','200-raw.json')).environment,rows};
fs.writeFileSync(path.join(dir,'comparison.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(rows));
