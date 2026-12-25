// Approved system browser, isolated temporary profile. No driver/browser download.
const { writeFile, readFile } = require("node:fs/promises");
const { existsSync } = require("node:fs");
const { spawn } = require("node:child_process");
const path = require("node:path");
const [url, tmp, out] = process.argv.slice(2);
const delay = ms => new Promise(r => setTimeout(r, ms));
const evidence = [];
let child, sock;
async function main() {
  const exe = process.env.MOMENTUM_QA_BROWSER || [process.env["ProgramFiles(x86)"],process.env.ProgramFiles].filter(Boolean).map(x=>path.join(x, "Microsoft/Edge/Application/msedge.exe")).find(existsSync);
  if (!exe) throw Error("No existing browser. Set MOMENTUM_QA_BROWSER; do not install a browser for this test.");
  const profile = path.join(tmp, "profile");
  child=spawn(exe,["--headless=new", "--disable-gpu","--disable-background-networking","--disable-extensions","--disable-component-update","--no-first-run","--no-default-browser-check","--remote-debugging-port=0","--remote-debugging-address=127.0.0.1","--user-data-dir="+profile,"--window-size=1280,920","about:blank"],{windowsHide:true,stdio:"ignore"});
  let port; for(let i=0;i<140;i++){try {port=Number.parseInt(await readFile(path.join(profile,"DevToolsActivePort"),"utf8"),10);if(port)break;}catch{}await delay(100);}
  if(!port) throw Error("Isolated browser did not start");
  const target=(await(await fetch("http://127.0.0.1:"+port+"/json/list")).json()).find(t=>t.type==="page");
  sock=new WebSocket(target.webSocketDebuggerUrl); await new Promise((resolve,reject)=>{sock.onopen=resolve;sock.onerror=reject;});
  let seq=0; const pending=new Map();
  sock.onmessage=ev=>{const m=JSON.parse(ev.data);const cb=pending.get(m.id);if(cb){pending.delete(m.id);if(m.error)cb[1](Error(m.error.message));else cb[0](m.result);}};
  const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,[resolve,reject]);sock.send(JSON.stringify({id,method,params}));});
  const js=async expression=>{const v=await cdp("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true}); if(v.exceptionDetails)throw Error(v.exceptionDetails.exception?.description||v.exceptionDetails.text);return v.result.value;};
  await cdp("Emulation.setDeviceMetricsOverride",{width:1280,height:920,deviceScaleFactor:1,mobile:false});
  const wait = async (condition, name, ms = 20000) => {
    const start = Date.now(); while (Date.now()-start < ms) { if (await js(condition)) { evidence.push(name); return; } await delay(90); }
    throw Error(name + ": " + (await js("document.body.innerText.slice(0,650)")));
  };
  const shoot = async name => { await js("document.fonts.ready.then(() => true)"); await delay(500);
    await writeFile(path.join(out, name+".png"), Buffer.from((await cdp("Page.captureScreenshot", {format:"png"})).data, "base64")); };
  await cdp("Page.enable"); await cdp("Runtime.enable"); await cdp("Page.navigate", {url});
  await wait('document.querySelectorAll(".settings-group").length===2 && !!window.settingsEvidence', "notification settings rendered");
  await js('document.documentElement.dataset.theme = "dark"');
  const s = '[role="switch"]';
  await js("document.querySelector("+JSON.stringify(s)+").click()");
  await wait('window.settingsEvidence.writes.includes("notificationPermission")', "permission switch persisted to in-memory backend");
  await js('document.querySelector("[aria-haspopup=listbox]").click()');
  await wait('document.querySelector("[role=listbox]")?.querySelectorAll("[role=option]").length===3', "anchored menu shows three choices");
  await shoot("01-notifications-menu");
  await cdp("Input.dispatchKeyEvent", {type:"keyDown",key:"Escape",code:"Escape",windowsVirtualKeyCode:27}); await cdp("Input.dispatchKeyEvent", {type:"keyUp",key:"Escape",code:"Escape",windowsVirtualKeyCode:27});
  await wait('!document.querySelector("[role=listbox]") && !!document.querySelector("[role=dialog]") && document.activeElement?.getAttribute("aria-haspopup")==="listbox"', "Escape returns focus to trigger and keeps settings open");
  await js('Array.from(document.querySelectorAll(".settings-nav-button")).find(x=>x.textContent.includes("实验室")).click()');
  await wait('!!document.querySelector("button[aria-label=岁时彩蛋]")', "real settings navigation opened Labs");
  await js('document.querySelector("button[aria-label=岁时彩蛋]").click()');
  await wait('window.settingsEvidence.writes.includes("labsSeasonalMoments") && !!document.querySelector(".settings-segments")', "enabling seasonal moments reveals controls and reaches settings adapter");
  await js('Array.from(document.querySelectorAll(".settings-segments")).at(0).querySelectorAll("button")[2].click()');
  await wait('Array.from(document.querySelectorAll(".settings-segments")).at(0).querySelectorAll("button")[2].getAttribute("aria-pressed")==="true"', "richness selection changes");
  await shoot("02-labs-enabled");
  await js('window.settingsEvidence.toast("A"); window.settingsEvidence.toast("B"); window.settingsEvidence.toastError("E");');
  await wait('document.querySelector(".md-toast")?.getAttribute("role")==="alert" && document.querySelector(".md-toast").textContent==="E"', "errors preempt ordinary toast");
  await wait('document.querySelector(".md-toast")?.textContent==="A"', "waiting notices resume", 9000);
  await js('Array.from(document.querySelectorAll(".settings-nav-button")).find(x=>x.textContent.includes("缓存与导入")).click()');
  const detect = 'Array.from(document.querySelectorAll("button")).find(x=>x.textContent.trim()==="检测")';
  await wait(detect + '!==undefined', "data page shows import control");
  await js(detect + ".click()");
  await wait('document.querySelector(".settings-operation-error")?.textContent.includes("离线验证")', "actual import failure stays next to its control");
  await js('window.settingsEvidence.toast("A normal notice")');
  await wait('!!document.querySelector(".settings-operation-error") && !!document.querySelector(".md-toast")', "an unrelated notice does not erase inline error");
  await js(detect + ".click()");
  await wait('!document.querySelector(".settings-operation-error")', "successful retry clears operation failure");
  await cdp("Emulation.setDeviceMetricsOverride",{width:570,height:720,deviceScaleFactor:1,mobile:false});
  await wait('getComputedStyle(document.querySelector(".settings-page-select")).display!=="none" && document.querySelector(".settings-page-body").scrollWidth <= document.querySelector(".settings-page-body").clientWidth+1', "compact layout fits with no horizontal overflow");
  await writeFile(path.join(out, "evidence.json"), JSON.stringify({ renderer:"production SettingsDialog, system Edge with isolated native settings fixture", evidence }, null, 2));
  console.log(JSON.stringify({out, evidence}));
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{sock?.close(); if(child && child.exitCode===null) {child.kill(); await new Promise(r=>{child.once("exit",r);setTimeout(r,1200);});}});
