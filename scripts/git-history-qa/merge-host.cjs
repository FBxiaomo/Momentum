// True production UI, preloaded project APIs and local Git over isolated Electron IPC. No model or network.
const {app,BrowserWindow,ipcMain}=require("electron"), fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),{execFileSync}=require("node:child_process");
const dir=process.argv[2],repo=path.join(dir,"repo"),git=(...args)=>execFileSync("git",args,{cwd:repo,encoding:"utf8",windowsHide:true}).trim(),sleep=n=>new Promise(r=>setTimeout(r,n));
app.setPath("userData",path.join(dir,"profile"));app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const win=new BrowserWindow({width:1280,height:850,useContentSize:true,show:false,webPreferences:{offscreen:true,contextIsolation:true,sandbox:true,backgroundThrottling:false,preload:path.join(dir,"preload.cjs")}});
 win.webContents.session.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]},(_,cb)=>cb({cancel:true}));win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
 const errors=[];win.webContents.on('console-message',ev=>{if(ev.level==='error'){errors.push(ev.message);console.error(ev.message)}});
 let pending=0;const tracked={handle:(name,fn)=>ipcMain.handle(name,async(...args)=>{pending++;try{return await fn(...args)}finally{pending--}})};
 const root=(e,id)=>{assert.equal(e.sender,win.webContents);assert.equal(e.senderFrame,e.sender.mainFrame);assert.equal(id,'qa-merge');return repo};
 ipcMain.handle('project:has-git',(e,id)=>fs.existsSync(path.join(root(e,id),'.git')));const lifecycle=require(path.join(dir,'lifecycle.cjs'));
 tracked.handle('project:workspace-location',(e,id,sid)=>lifecycle.locateWorkspace(root(e,id),sid));
 tracked.handle('project:workspace-managed',(e,id,key)=>lifecycle.inspectManagedWorkspace(root(e,id),key));
 require(path.join(dir,'commit.cjs')).registerGitCommitIpc(tracked,root,()=>undefined,()=>{});
 require(path.join(dir,'history.cjs')).registerHistoryIpc(tracked,root,()=>undefined);
 require(path.join(dir,'merge.cjs')).registerMergeIpc(tracked,root,()=>undefined,path.join(dir,'drafts'),()=>false);
 const progress=s=>fs.appendFileSync(path.join(dir,'progress.log'),Date.now()+' '+s+'\n');let png,seq=0;win.webContents.on('paint',(_e,_r,img)=>{if(!img.isEmpty()){png=img.toPNG();seq++}});progress('ready');
 const js=s=>win.webContents.executeJavaScript(s), wait=async s=>{progress('waiting: '+s);for(let i=0;i<180;i++){if(await js(s))return;await sleep(100)}throw Error('Timeout: '+s+' / '+await js("document.body.innerText.slice(-1800)"))};
 const click=s=>js('document.querySelector('+JSON.stringify(s)+').click()'),txt=(sel,text)=>js('Array.from(document.querySelectorAll('+JSON.stringify(sel)+')).find(el=>el.textContent.trim()==='+JSON.stringify(text)+').click()');
 const shot=async name=>{await sleep(180);const last=seq;win.webContents.invalidate();for(let i=0;i<25&&seq===last;i++)await sleep(60);if(png&&seq>last){fs.writeFileSync(path.join(dir,name),png);progress(name);return}if(!win.webContents.debugger.isAttached())win.webContents.debugger.attach("1.3");const pic=await win.webContents.debugger.sendCommand("Page.captureScreenshot",{format:"png",fromSurface:false});fs.writeFileSync(path.join(dir,name),Buffer.from(pic.data,'base64'))};
 const oldHead=git('rev-parse','main'),source=git('rev-parse','feature/guide');await win.loadFile(path.join(dir,'index.html'));await wait("!!document.querySelector('.ws-history')");await click('.ws-history');
 await wait("document.querySelectorAll('.gh-point').length===3");await click('.gm-help');await wait("document.querySelectorAll('.gm-guide article').length===4");await shot('history-guide.png');await click('.gm-guide-panel .gh-close');
 await click('.gh-point[data-oid="'+source+'"]');await click('.gh-merge-start');
 await wait("document.querySelector('.gm-pair select')?.value==='feature/guide'&&document.querySelectorAll('.gm-pair select')[1]?.value==='main'");
 await click('.gm-panel .gm-primary');await wait("document.querySelector('.gm-counts dd:last-child') && !!document.querySelector('.gm-card .gm-primary')");
 assert.equal(await js("document.querySelectorAll('.gm-counts dd')[2].textContent"),'1');assert.equal(git('rev-parse','main'),oldHead);await shot('merge-preview.png');
 await click('.gm-card .gm-primary');await wait("!!document.querySelector('.gm-editor textarea')");assert.equal(await js("document.querySelector('.gm-final .gm-primary').disabled"),true);
 await js("document.querySelector('.gm-editor').scrollIntoView({block:'center'})");await shot('merge-conflict.png');
 win.setContentSize(590,760);await sleep(200);await js("document.querySelector('.gm-editor').scrollIntoView({block:'start'})");assert.equal(await js("document.querySelector('.gm-panel').scrollWidth>document.querySelector('.gm-panel').clientWidth"),false);await shot('merge-conflict-narrow.png');win.setContentSize(1280,850);
 await click('.gm-panel .gh-close');await wait("!document.querySelector('.gm-panel')");await click('.gh-merge-start');await wait("!!document.querySelector('.gm-card .gm-button')");await click('.gm-card .gm-button');await wait("!!document.querySelector('.gm-editor textarea')");
 await js("document.querySelector('.gm-editor textarea').focus();document.querySelector('.gm-editor textarea').select()");await win.webContents.insertText('export const title = "横向图谱 · 指南";\n');
 await wait("!document.querySelector('.gm-result .gm-primary').disabled");await click('.gm-result .gm-primary');await wait("!document.querySelector('.gm-final .gm-primary').disabled&&document.querySelector('.gm-chip')?.textContent==='已处理'");assert.equal(git('rev-parse','main'),oldHead);
 const summary=".gm-conflicts + .gm-base summary";await click(summary);await wait("document.querySelectorAll('.gm-diff select option').length>=3");
 await js("(()=>{let s=document.querySelector('.gm-diff select');s.value='panel.ts';s.dispatchEvent(new Event('change',{bubbles:true}))})()");await wait("document.querySelector('.gm-diff pre')?.textContent.includes('横向图谱 · 指南')");
 await click('.gm-check button');await wait("document.querySelector('.gm-check [role=status]')?.textContent.includes('差异检查通过')");await click('.gm-final .gm-primary');await wait("!!document.querySelector('.gm-final code')");const merged=git('rev-parse','main');assert.notEqual(merged,oldHead);
 assert.deepEqual(git('rev-list','--parents','-n','1','main').split(' '),[merged,oldHead,source]);assert.equal(git('show','main:panel.ts'),'export const title = "横向图谱 · 指南";');assert.equal(git('rev-parse','feature/guide'),source);assert.equal(git('status','--porcelain'),'');
 await shot('merge-success.png');await click('.gm-final .gm-primary');await wait("!document.querySelector('.gm-panel')&&document.querySelector('.gh-point.selected')?.dataset.oid==='"+merged+"'");assert.deepEqual(errors,[]);

 const sourceAfterMerge=git('rev-parse','main');
 const setValue=(selector,value)=>js("(()=>{const el=document.querySelector("+JSON.stringify(selector)+");el.value="+JSON.stringify(value)+";el.dispatchEvent(new Event('change',{bubbles:true}))})()");
 for(const [target,mode] of [['qa/linear','auto'],['qa/merge-commit','merge-commit']]){
  const before=git('rev-parse',target);await click('.gh-merge-start');await wait("document.querySelector('.gm-pair select option[value=main]')");
  await setValue('.gm-pair label:first-child select','main');await setValue('.gm-pair label:last-child select',target);await click('.gm-panel .gm-primary');
  await wait("!!document.querySelector('.gm-card select')");assert.ok(await js("document.querySelector('.gm-summary').textContent.includes('可以快进')"));assert.equal(await js("document.querySelector('.gm-card select').options.length"),2);
  await setValue('.gm-card select',mode);if(mode==='auto')await shot('merge-fast-forward.png');await click('.gm-card .gm-primary');await wait("document.querySelector('.gm-final .gm-primary')&&!document.querySelector('.gm-final .gm-primary').disabled");
  assert.equal(git('rev-parse',target),before);await click('.gm-final .gm-primary');await wait("!!document.querySelector('.gm-final code')");
  const after=git('rev-parse',target);
  if(mode==='auto')assert.equal(after,sourceAfterMerge);else {assert.notEqual(after,sourceAfterMerge);assert.deepEqual(git('rev-list','--parents','-n','1',target).split(' '),[after,before,sourceAfterMerge])}
  await click('.gm-panel .gh-close');await wait("!document.querySelector('.gm-panel')");
 }

 assert.deepEqual(errors,[]);

 await click('.gh-point[data-oid="'+source+'"]');await wait("!!document.querySelector('.gh-summary button.gm-quiet')");await click('.gh-summary button.gm-quiet');await wait("!document.querySelector('.gh-dialog') && !!document.querySelector('.ws-manage-form') && Array.from(document.querySelectorAll('.ws-manage-form select')).some(el=>el.value==='feature/guide')");
 assert.equal(git('rev-parse','feature/guide'),source);await click('.ws-history');await wait("!!document.querySelector('.gh-ws-toggle')");await click('.gh-ws-toggle');
 await wait("Array.from(document.querySelectorAll('.gh-ws-row')).some(el=>el.textContent.includes('qa/external'))");await js("Array.from(document.querySelectorAll('.gh-ws-row')).find(el=>el.textContent.includes('qa/external')).click()");
 await wait("!!document.querySelector('.gh-ws-manage')");await click('.gh-ws-manage');await wait("!document.querySelector('.gh-dialog')&&Array.from(document.querySelectorAll('.ws-panel select')).some(sel=>sel.selectedOptions[0]?.textContent==='qa/external')");
 assert.ok(fs.existsSync(path.join(dir,'external-checkout','.git')));
 for(let idle=0,ticks=0;idle<4;){await sleep(120);idle=pending?0:idle+1;if(++ticks>100)throw Error('IPC did not drain before teardown')}
 assert.deepEqual(errors,[]);
 const report={graphBranchManager:true,graphWorkspaceManager:true,handoffWasNonDestructive:true,source,targetBefore:oldHead,targetAfter:merged,twoParents:true,sourceRetained:true,dirty:false,realConflictFiles:1,fastForwardVerified:true,forcedTwoParentMergeVerified:true,manualResolution:true,unchangedUntilConfirmation:true,resumed:true,confirmedFinalPatch:true,narrowOverflow:false,aiInvocations:0,rendererErrors:errors,directory:dir};
 fs.writeFileSync(path.join(dir,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));app.exit(0);
}).catch(e=>{fs.writeFileSync(path.join(dir,'failure.log'),String(e?.stack||e));console.error(e);app.exit(1)});
