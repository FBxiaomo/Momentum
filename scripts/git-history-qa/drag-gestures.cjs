// Drive actual Chromium mouse input (including the native scrollbar), not DOM-dispatched pointer events.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
module.exports=async function(win,dir){
 const wc=win.webContents,js=s=>wc.executeJavaScript(s),sleep=n=>new Promise(r=>setTimeout(r,n));
 const frame=()=>js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
 const mouse=async(type,x,y,buttons)=>{wc.sendInputEvent({type:({mousePressed:'mouseDown',mouseReleased:'mouseUp',mouseMoved:'mouseMove'})[type],x:Math.round(x),y:Math.round(y),button:'left',modifiers:buttons?['leftButtonDown']:[],clickCount:type==='mouseMoved'?0:1});await sleep(5)};
 const pos=()=>js('document.querySelector(".gh-scroll").scrollLeft');
 const box=()=>js('(()=>{const e=document.querySelector(".gh-scroll"),r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,cw:e.clientWidth,ch:e.clientHeight,sw:e.scrollWidth,sh:e.scrollHeight}})()');
 const reset=async()=>{await js('document.querySelector(".gh-scroll").scrollLeft=0');await frame();await sleep(100)};
 await reset();
 const b=await box();assert.ok(b.sw>b.cw*3);assert.ok(b.h>b.ch,'native horizontal scrollbar has no measurable gutter');
 await js('window.__dragEvents=[];const nativeCapture=Element.prototype.setPointerCapture;Element.prototype.setPointerCapture=function(id){window.__dragEvents.push({type:"setPointerCapture",target:this.className});return nativeCapture.call(this,id)};for(const type of ["pointerdown","pointerup","pointercancel","gotpointercapture","lostpointercapture","pointermove"])document.addEventListener(type,e=>{window.__dragEvents.push({type,target:e.target.className?.baseVal??e.target.className,buttons:e.buttons,x:e.clientX,y:e.clientY})},true)');
 const thumb=b.x+b.cw*b.cw/b.sw/2,sy=b.y+b.ch+(b.h-b.ch)/2,cy=b.y+b.ch-25,cx=b.x+b.cw*.65;
 async function gesture(label,x,y,delta,expectedSign){
   await reset();await js('window.__dragEvents=[]');
   await mouse('mousePressed',x,y,1);await sleep(40);
   const samples=[];let last=await pos();
   for(let i=1;i<=24;i++){await mouse('mouseMoved',x+delta*i/24,y,1);await frame();const p=await pos();samples.push(p-last);last=p}
   await mouse('mouseReleased',x+delta,y,0);await frame();await sleep(50);
   const released=await pos();
   const finalY=label==='scrollbar'?cy:y;
   await mouse('mouseMoved',cx,finalY,0);await frame();await mouse('mouseMoved',cx+80,finalY,0);await frame();await sleep(50);
   const after=await pos(),events=await js('window.__dragEvents');
   return {label,start:0,released,after,monotonic:samples.every(n=>n*expectedSign>=-1),samples,events};
 }
 const bar=await gesture('scrollbar',thumb,sy,b.cw*.60,1);
 const barShot=await win.capturePage();if(!barShot.isEmpty())fs.writeFileSync(path.join(dir,'drag-scrollbar-after.png'),barShot.toPNG());
 const pan=await gesture('canvas',cx,cy,-Math.min(300,b.cw*.35),1);
 const image=await win.capturePage();if(!image.isEmpty())fs.writeFileSync(path.join(dir,'drag-after.png'),image.toPNG());
 // The browser/OS can swallow pointerup. A move with no primary button must never pan again.
 await reset();await js('window.__dragEvents=[]');await mouse('mousePressed',cx,cy,1);await mouse('mouseMoved',cx-120,cy,1);await frame();
 const lostUpBefore=await pos();
 await mouse('mouseMoved',cx-230,cy,0);await frame();const lostUpAfter=await pos();
 await mouse('mouseReleased',cx-230,cy,0);await frame();
 // Losing focus also terminates capture, even if input release never reaches the canvas.
 await reset();await mouse('mousePressed',cx,cy,1);await mouse('mouseMoved',cx-100,cy,1);await frame();
 const blurBefore=await pos();await js('window.dispatchEvent(new Event("blur"))');
 await mouse('mouseMoved',cx-250,cy,1);await frame();const blurAfter=await pos();await mouse('mouseReleased',cx-250,cy,0);
 const results={viewport:b,bar,pan,lostUpBefore,lostUpAfter,blurBefore,blurAfter};fs.writeFileSync(path.join(dir,'drag-results.json'),JSON.stringify(results,null,2));
 console.log(JSON.stringify({viewport:b,bar:{released:bar.released,after:bar.after,monotonic:bar.monotonic,captures:bar.events.filter(e=>e.type==='setPointerCapture')},pan:{released:pan.released,after:pan.after,monotonic:pan.monotonic,captures:pan.events.filter(e=>e.type==='setPointerCapture')},dir}));
 assert.ok(bar.released>b.sw*.35,'scrollbar thumb did not map to native scroll range');
 assert.ok(bar.monotonic,'scrollbar motion reversed');
 assert.equal(bar.after,bar.released,'scrollbar left phantom pan after mouseup');
 assert.equal(bar.events.filter(e=>e.type==='setPointerCapture').length,0,'scrollbar captured by graph');
 assert.ok(pan.released>200,'canvas did not pan');
 assert.ok(pan.monotonic,'canvas pan reversed');assert.equal(pan.after,pan.released,'canvas left phantom pan after mouseup');
 assert.ok(pan.events.some(e=>e.type==='setPointerCapture'),'canvas did not capture pointer');
 assert.equal(lostUpAfter,lostUpBefore,'missing mouseup left pan active');
 assert.equal(blurAfter,blurBefore,'window blur left pan active');
 assert.equal(await js('document.querySelector(".gh-canvas").hasAttribute("data-panning")'),false);
 console.log(JSON.stringify({lostUpBefore,lostUpAfter,blurBefore,blurAfter}));
 console.log('PASS: exclusive native scrollbar/canvas gestures, hover, missing mouseup and blur');
};
