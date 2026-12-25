// Real production history service IPC, without renderer timings. The aggregate QA bundle
// imports Electron transitively; use an isolated main process, not mocks or app settings.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{execFileSync,spawnSync}=require('node:child_process');
const dir=path.resolve(process.argv[2]),variant=process.argv[3]||'after',results=[];
if(!process.versions.electron){
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
 const result=spawnSync(require('electron'),[__filename,dir,variant],{env,windowsHide:true,stdio:'inherit',timeout:30000});
 process.exit(result.status??1);
}
const {app}=require('electron');
app.setPath('userData',path.join(dir,variant,'tail-profile'));
process.env.MOMENTUM_HOME=path.join(dir,variant,'isolated-momentum-home');
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const api=require(path.join(dir,variant,'history-ipc.cjs'));
 for(const size of [100,200]){
  const m=JSON.parse(fs.readFileSync(path.join(dir,'repo-'+size+'.json'),'utf8'));
  const sha=execFileSync('git',['-C',m.repo,'rev-list','--topo-order','--all'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/),handlers={};
  api.registerHistoryIpc({handle:(name,fn)=>{handlers[name]=fn}},()=>m.repo,()=>undefined,()=>{throw Error('unused')});
  const offset=Math.floor((sha.length-1)/48)*48,p=await handlers['project:history']({},'history-qa',48,offset);
  assert.equal(p.hasMore,false);assert.deepEqual(p.commits.map(c=>c.id),sha.slice(offset));
  results.push({size,commitCount:sha.length,tailOffset:offset,returned:p.commits.length,hasMore:p.hasMore});
 }
 console.log(results);fs.writeFileSync(path.join(dir,variant,'tail-check.json'),JSON.stringify(results,null,2));app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});
