const {app,BrowserWindow}=require("electron"),fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict");
const dir=process.argv[2],sleep=n=>new Promise(r=>setTimeout(r,n));
app.setPath("userData",path.join(dir,"profile"));
app.disableHardwareAcceleration();
app.whenReady().then(async()=>{
 const win=new BrowserWindow({width:1200,height:780,useContentSize:true,show:false,webPreferences:{offscreen:true,sandbox:true,contextIsolation:true,backgroundThrottling:false}});
 win.webContents.session.webRequest.onBeforeRequest({urls:["http://*/*","https://*/*"]},(_,cb)=>cb({cancel:true}));
 win.webContents.setWindowOpenHandler(()=>({action:"deny"}));
 const errors=[];win.webContents.on("console-message",ev=>{if(ev.level==="error"||ev.level===3){errors.push(ev.message);console.error(ev.message);}});
 const js=s=>win.webContents.executeJavaScript(s,true);
 const wait=async s=>{for(let i=0;i<100;i++){if(await js("Boolean("+s+")"))return;await sleep(80);}throw Error(s+" : "+await js("document.body.innerText.slice(0,500)"))};
 const screenshot=async name=>{await js("document.fonts.ready");await sleep(650);fs.writeFileSync(path.join(dir,name+".png"),(await win.webContents.capturePage()).toPNG());};
 const radius=selector=>js("getComputedStyle(document.querySelector("+JSON.stringify(selector)+")).borderRadius");
 const sendShape=()=>js(`(() => {
   const button=document.querySelector('.send-btn');
   return [getComputedStyle(button).borderRadius, getComputedStyle(button,'::after').content,
     getComputedStyle(button,'::before').backgroundImage,button.getBoundingClientRect().toJSON()];
 })()`);
 const readBrand=()=>js(`JSON.stringify({
   send:['--mom-brand-violet','--mom-brand-rose'].map(k=>getComputedStyle(document.querySelector('.send-btn')).getPropertyValue(k).trim()),
   accent:getComputedStyle(document.documentElement).getPropertyValue('--color-accent').trim()
 })`);
 const read=()=>js("JSON.stringify({gate:document.documentElement.dataset.labsFluidFrost??null,card:getComputedStyle(document.querySelector('.input-card'),'::before').backgroundImage,box:getComputedStyle(document.querySelector('.input-card')).boxShadow,stage:document.querySelector('.inspiration-field')?.dataset.field,greeting:getComputedStyle(document.querySelector('.chat-empty-greeting')).filter,hero:document.querySelectorAll('.inspiration-field').length,title:getComputedStyle(document.querySelector('.chat-empty-greeting > span')).backgroundClip,rect:document.querySelector('.input-card').getBoundingClientRect().toJSON()})");
 await win.loadFile(path.join(dir,"index.html"));
 await wait("window.frostQA && document.querySelector('.input-card') && document.querySelector('.chat-empty-greeting')");
 await wait("document.querySelector('.inspiration-field')?.dataset.theme==='dark'");
 await sleep(2300); const baseline=JSON.parse(await read()); const brandDark=await readBrand(); const originalSend=await sendShape(); await screenshot("01-dark-off");
 assert.equal(baseline.gate,null);assert.equal(baseline.hero,1);assert.ok(baseline.stage);
 // The field belongs to new chats even without the Labs controls. Exercise a
 // complete shuffle on the rendered canvas and verify stable session identity.
 const rotation=[baseline.stage];
 for(let i=1;i<=16;i++){
   await js("frostFixture.setWelcomeSession('fixture-"+i+"')");
   await wait("document.querySelector('.inspiration-field')?.dataset.field !== "+JSON.stringify(rotation.at(-1))+" && !!document.querySelector('.inspiration-field[data-field]')");
   rotation.push(JSON.parse(await read()).stage);
 }
 assert.equal(new Set(rotation.slice(0,16)).size,16);
 assert.notEqual(rotation[15],rotation[16]);
 await js("frostFixture.setWelcomeSession('fixture')");
 await wait("document.querySelector('.inspiration-field')?.dataset.field === "+JSON.stringify(baseline.stage));
 // Check the actual call to action. A neutral override can mask a correct accent token.
 await js("frostFixture.setHome(true)");
 await wait("document.querySelector('.creation-welcome-action')");
 for(const [theme,fill,ink] of [
   ["light","rgb(126, 91, 239)","rgb(255, 255, 255)"],
   ["dark","rgb(167, 139, 250)","rgb(27, 27, 27)"],
 ]){
   await js("document.documentElement.dataset.theme="+JSON.stringify(theme));
   await wait("document.querySelector('.inspiration-field')?.dataset.theme==="+JSON.stringify(theme));
   await wait("getComputedStyle(document.querySelector('.creation-welcome-action')).backgroundColor==="+JSON.stringify(fill));
   assert.equal(await js("getComputedStyle(document.querySelector('.creation-welcome-action')).color"),ink);
   assert.equal(await radius('.creation-welcome-action'),'9999px');
   assert.equal(JSON.parse(await read()).stage,baseline.stage);
 }
 await js("frostFixture.setHome(false)");
 await wait("!document.querySelector('.creation-welcome-action')");
 await js("frostQA.store.getState().setLabsNewUi(true)");
 await wait("document.documentElement.dataset.labsFluidFrost==='true'");
 const current=()=>js("document.querySelector('.inspiration-field')?.dataset.phase");
 await wait("document.querySelector('.inspiration-field')?.dataset.theme==='dark'");
 const phase=await current(); await sleep(550);assert.notEqual(await current(),phase);
 const enabled=JSON.parse(await read()); assert.equal(enabled.stage,baseline.stage);assert.notEqual(enabled.card,baseline.card);assert.equal(enabled.greeting,"none");assert.equal(enabled.hero,1);assert.equal(enabled.title,"text");assert.deepEqual(enabled.rect,baseline.rect);
 assert.equal(await js("getComputedStyle(document.querySelector('.composer-send-group')).display"),"contents");
 assert.deepEqual(await sendShape(),originalSend);
 assert.equal(await radius('.input-card'),'24px');
 assert.equal(await js("getComputedStyle(document.querySelector('.input-card'),'::before').maskImage"),'none');
 await js("document.querySelector('[aria-haspopup=listbox]').parentElement.hidden=true");
 assert.equal(await readBrand(),brandDark); await screenshot("02-dark-on");
 // Freeze production WAAPI timelines only in the fixture to inspect intermediate frames.
 const enterChat=async()=>{
   await js("frostFixture.setTextMode(true)");
   await wait("document.querySelector('[data-field-exit]') && document.querySelector('.chat-message-content')");
 };
 const welcome=async()=>{
   // The first visible canvas and the finished worker frame must be the same scene.
   await js(`(() => {
     window.firstField=null;
     const observer=new MutationObserver(()=>{
       const art=document.querySelector('.inspiration-field');
       if(!art)return;
       window.firstField=art.dataset.preview;
       observer.disconnect();
     });
     observer.observe(document.querySelector('.chat-messages'),{childList:true,subtree:true});
     frostFixture.setTextMode(false);
   })()`);
   await wait("document.querySelector('.inspiration-field[data-field]')");
   assert.equal(await js("window.firstField"),baseline.stage);
   assert.equal(JSON.parse(await read()).stage,baseline.stage);
   await sleep(180);
 };
 await enterChat();
 await js(`window.exitFrames=document.querySelector('.chat-messages').getAnimations({subtree:true}).filter(a=>a instanceof Animation && !(a instanceof CSSAnimation) && !(a instanceof CSSTransition));window.exitFrames.forEach(a=>a.pause())`);
 assert.equal(await js("window.exitFrames.length"),4);
 for(const time of [100,220,330,460]){
   await js("window.exitFrames.forEach(a=>a.currentTime="+time+")");
   await sleep(90);
   fs.writeFileSync(path.join(dir,'exit-'+time+'.png'),(await win.webContents.capturePage()).toPNG());
 }
 await js("window.exitFrames.forEach(a=>a.play())");
 await wait("!document.querySelector('.chat-empty-brand-stage')");
 assert.equal(await js("getComputedStyle(document.querySelector('.chat-message-content')).opacity"),'1');
 await welcome();
 await js("frostQA.store.getState().setPerformanceMode('balanced')");
 await enterChat();
 await js("frostQA.store.getState().setPerformanceMode('lite')");
 await wait("!document.querySelector('.chat-empty-brand-stage')");
 assert.equal(await js("getComputedStyle(document.querySelector('.chat-message-content')).opacity"),'1');
 await welcome();
 await js("frostFixture.setTextMode(true)");
 await wait("document.querySelector('.chat-message-content')");
 assert.equal(await js("document.querySelector('.chat-empty-brand-stage')"),null);
 assert.equal(await js("document.querySelector('.chat-message-content').getAnimations().length"),0);
 await js("frostQA.store.getState().setPerformanceMode('full')");
 await welcome();
 await js("document.documentElement.dataset.theme='light'");
 const brandLight=await readBrand();
 await js("frostQA.store.getState().setLabsNewUi(false)");
 assert.equal(await readBrand(),brandLight);
 await js("frostQA.store.getState().setLabsNewUi(true)");
 await screenshot("03-light-on");
 await wait("document.querySelector('.inspiration-field')?.dataset.theme==='light'");
 // Hover over the enabled control without submitting the isolated draft.
 await js(`document.querySelector('.chat-input').focus()`);
 await win.webContents.insertText('预览输入框');
 await wait(`document.querySelector('.send-btn:enabled')`);
 const aim=await js(`(()=>{const b=document.querySelector('.send-btn').getBoundingClientRect();return {x:Math.round(b.x+24),y:Math.round(b.y+22)}})()`);
 const move=(x,y)=>win.webContents.sendInputEvent({type:'mouseMove',x,y});
 move(aim.x,aim.y);
 await wait(`document.querySelector('.input-card[data-frost-lit]') && document.querySelector('.send-btn:hover')`);
 await screenshot('15-send-hover');
 assert.equal(await js("getComputedStyle(document.querySelector('.send-btn'),'::after').content"),'none');
 move(400,300);
 await wait(`!document.querySelector('.input-card[data-frost-lit]')`);

 await js(`document.querySelector('.chat-input').select()`);
 win.webContents.sendInputEvent({type:'keyDown',keyCode:'Backspace'});
 win.webContents.sendInputEvent({type:'keyUp',keyCode:'Backspace'});
 await wait(`document.querySelector('.send-btn:disabled')`);
 await js("document.querySelector('[aria-haspopup=listbox]').parentElement.hidden=false");
 await js("frostQA.store.getState().setPerformanceMode('lite')");
 await js("document.querySelector('[aria-haspopup=listbox]').click()");
 await wait("document.querySelector('.md-select-options')");
 assert.equal(await js("getComputedStyle(document.querySelector('.md-select-options')).backdropFilter"),"none");
 await screenshot("04-light-lite-menu");
 assert.equal(await radius('[aria-haspopup=listbox]'),'9999px');
 assert.equal(await radius('.md-select-options'),'24px');
 assert.equal(await radius('.md-select-options .md-menu-item'),'9999px');
 await js("document.querySelector('[aria-haspopup=listbox]').click()");
 await js("frostFixture.setSettings(true)");
 await wait("document.querySelector('.settings-panel-v3')");
 await screenshot("05-light-labs");
 assert.equal(await radius('.settings-group-body'),'20px');
 assert.equal(await radius('.settings-panel-v3'),'24px');
 await js("document.documentElement.dataset.theme='dark'");
 assert.equal(await js("getComputedStyle(document.querySelector('.settings-navigation')).backgroundImage"),"none");
 assert.equal(await js("getComputedStyle(document.querySelector('.chat-composer-dock')).backgroundImage"),"none");
 await wait("document.querySelector('.inspiration-field')?.dataset.theme==='dark'");
 const still=await current(); await sleep(300);assert.equal(await current(),still);
 await screenshot("06-dark-labs");
 await js("frostQA.store.getState().setPerformanceMode('balanced')");
 await wait("document.querySelector('.inspiration-field').dataset.phase!=="+JSON.stringify(still));
 assert.equal(await js("document.querySelectorAll('.chat-empty-brand-stage button').length"),0);
 const toggle="button[aria-label=新版页面]";
 await wait("document.querySelector("+JSON.stringify(toggle)+")");
 await js("document.querySelector("+JSON.stringify(toggle)+").click()");
 await wait("!document.documentElement.dataset.labsFluidFrost && frostQA.storage.labsNewUi===false");
 await js("frostFixture.setSettings(false);frostQA.store.getState().setPerformanceMode('full')");
 assert.deepEqual(JSON.parse(await read()),baseline);
 await screenshot("07-dark-restored");
 await js("frostQA.store.getState().setLabsNewUi(true);frostFixture.setTextMode(true)");
 await wait("document.querySelector('.prose pre')");
 assert.equal(await js("getComputedStyle(document.querySelector('.prose')).filter"),"none");
 assert.equal(await js("getComputedStyle(document.querySelector('.prose pre')).filter"),"none");
 await screenshot("08-dark-content");
 // Phase two: actual project tree, selection, Mlin and shared menus.
 const mouse=async(selector,button="left")=>{
   const {x,y}=await js("(()=>{const r=document.querySelector("+JSON.stringify(selector)+").getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()");
   win.webContents.sendInputEvent({type:"mouseMove",x,y});
   win.webContents.sendInputEvent({type:"mouseDown",button,x,y,clickCount:1});
   win.webContents.sendInputEvent({type:"mouseUp",button,x,y,clickCount:1});
 };
 const key=keyCode=>{win.webContents.sendInputEvent({type:"keyDown",keyCode});win.webContents.sendInputEvent({type:"keyUp",keyCode})};
 await js("frostFixture.setTextMode(false);frostFixture.setSidebar(true);frostQA.store.getState().setPerformanceMode('full');frostQA.store.getState().setLabsNewUi(false)");
 await wait("document.querySelector('.pt-session-item.active') && document.querySelector('.mlin-floating-companion')");
 const readRows=()=>js("JSON.stringify(['.pt-project-row.is-current','.pt-session-item.active','.mlin-floating-companion'].map(s=>{const e=document.querySelector(s),c=getComputedStyle(e);return {background:c.backgroundImage,rect:e.getBoundingClientRect().toJSON(),shadow:c.boxShadow}}))");
 const phaseTwoOff=await readRows();await screenshot("09-sidebar-off");
 await js("frostQA.store.getState().setLabsNewUi(true)");
 const phaseTwoOn=await readRows();assert.notEqual(phaseTwoOn,phaseTwoOff);
 assert.deepEqual(JSON.parse(phaseTwoOn).map(x=>x.rect),JSON.parse(phaseTwoOff).map(x=>x.rect));
 assert.equal(await js("getComputedStyle(document.querySelector('.sidebar')).backgroundImage"),"none");
 await screenshot("10-sidebar-dark-on");
 assert.equal(await radius('.pt-project-row.is-current'),'9999px');
 await mouse(".pt-session-item.active","right");await wait("document.querySelector('[data-pt-menu]')");
 const menuDark=await js("getComputedStyle(document.querySelector('[data-pt-menu]')).backgroundImage");assert.notEqual(menuDark,"none");
 key("Down");await wait("document.activeElement?.matches('[data-pt-menu] button')");
 await screenshot("11-session-menu-keyboard");
 key("Escape");await wait("!document.querySelector('[data-pt-menu]')");
 await mouse(".pt-session-item:not(.active)");
 await wait("document.querySelector('.pt-session-item.active')?.textContent.includes('Git')");
 await js("document.documentElement.dataset.theme='light';frostQA.store.getState().setPerformanceMode('balanced')");
 await mouse(".mlin-floating-companion","right");await wait("document.querySelector('[data-context-menu]')");
 assert.equal(await js("getComputedStyle(document.querySelector('[data-context-menu]')).backdropFilter"),"none");
 await screenshot("12-mlin-menu-light");
 // Capture the original Mlin status component after its entrance has settled.
 assert.equal(await js("getComputedStyle(document.querySelector('.chat-live-status-layer')).filter"),"none");
 key("Escape");await wait("!document.querySelector('[data-context-menu]')");
 await mouse(".pt-project-row.is-current","right");await wait("document.querySelector('[data-pt-menu] .is-danger')");
 await mouse("[data-pt-menu] .is-danger");await wait("document.querySelector('[role=alertdialog]')");
 assert.notEqual(await js("getComputedStyle(document.querySelector('.frost-dialog-surface')).backgroundImage"),"none");
 assert.equal(await js("getComputedStyle(document.querySelector('[data-modal-overlay]')).backdropFilter"),"none");
 await screenshot("14-confirm-dialog-light");
 assert.equal(await radius('.frost-dialog-surface'),'24px');
 key("Escape");await wait("!document.querySelector('[role=alertdialog]')");
 await js("frostQA.store.getState().setLabsNewUi(false);document.documentElement.dataset.theme='dark';frostQA.store.getState().setPerformanceMode('full')");
 assert.deepEqual(JSON.parse(await readRows()).map(x=>[x.background,x.shadow]),JSON.parse(phaseTwoOff).map(x=>[x.background,x.shadow]));
 await screenshot("13-sidebar-restored");
 fs.writeFileSync(path.join(dir,"phase-two-evidence.json"),JSON.stringify({phaseTwoOff:JSON.parse(phaseTwoOff),phaseTwoOn:JSON.parse(phaseTwoOn),menuDark,balancedBackdropFilter:"none",errors},null,2));
 fs.writeFileSync(path.join(dir,"evidence.json"),JSON.stringify({renderer:"Electron isolated production ChatInput, WelcomeStage, LightField, TypewriterGreeting, Select and SettingsDialog; fixture conversation shell and sample text",baseline,enabled,rotation,errors},null,2));
 console.log("EVIDENCE "+dir);app.exit(errors.length?1:0);
}).catch(e=>{console.error(e);app.exit(1)});
