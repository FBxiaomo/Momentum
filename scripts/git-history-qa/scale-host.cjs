// Run only from scale.mjs. Production component, actual Electron preload/IPC and Git; no network.
const { app, BrowserWindow, ipcMain } = require('electron'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict'), os = require('node:os');
const [dir, variant, size] = process.argv.slice(2), bundle = path.join(dir, variant), meta = JSON.parse(fs.readFileSync(path.join(dir, 'repo-' + size + '.json')));
const runGit = (...args) => require('node:child_process').execFileSync('git', ['-C', meta.repo, ...args], { encoding: 'utf8', windowsHide: true }).trim();
meta.oldName = 'feature/ui-inspector-019-wide-layout-branch-name-really-long-for-a-narrow-viewport';
meta.oldTip = runGit('rev-parse', meta.oldName);
meta.targetHistoryRank = runGit('log', '--topo-order', '--all', '--format=%H').split(/\r?\n/).indexOf(meta.oldTip) + 1;
assert.ok(meta.targetHistoryRank > 48);
app.on('window-all-closed', () => { });
app.disableHardwareAcceleration();
// Optional per-V8-isolate old-space budget; never reserve host RAM or change OS settings.
if (process.env.GH_QA_LOW_MEMORY === '1') app.commandLine.appendSwitch('js-flags','--max-old-space-size=96');
app.setPath('userData', path.join(bundle, 'profile-' + size));
process.env.MOMENTUM_HOME = path.join(bundle, 'isolated-momentum-home');
const api = require(path.join(bundle, 'history-ipc.cjs')); const { registerHistoryIpc } = api;
const sleep = n => new Promise(r => setTimeout(r, n));
const timeline=[];const mark=(stage)=>timeline.push({stage,epoch:Date.now()});
app.whenReady().then(async () => {
    let win = null, stats = [], calls = [], failures = [];
    ipcMain.handle('project:has-git', (_, id) => id === 'history-qa');
    if (api.locateWorkspace) ipcMain.handle('project:workspace-location', (e,id,sid) => {assert.ok(win && e.sender===win.webContents && id==='history-qa');return api.locateWorkspace(meta.repo,sid)});
    if (api.readGitCommitCount) ipcMain.handle('project:commit-count', (e,id) => {assert.ok(win && e.sender===win.webContents && id==='history-qa');return api.readGitCommitCount(meta.repo)});
    if (api.inspectManagedWorkspace) ipcMain.handle('project:workspace-managed', (e,id,key) => {assert.ok(win && e.sender===win.webContents && id==='history-qa');return api.inspectManagedWorkspace(meta.repo,key)});
    const tap = { handle: (ch, handler) => ipcMain.handle(ch, async (e, ...args) => { const t = performance.now(); const res = await handler(e, ...args); calls.push({ ch, ms: performance.now() - t, bytes: Buffer.byteLength(JSON.stringify(res) ?? '') }); return res; }) };
    registerHistoryIpc(tap, (e, id) => { assert.ok(win && e.sender === win.webContents && e.senderFrame === e.sender.mainFrame && id === 'history-qa'); return meta.repo; }, () => undefined, () => { throw Error('should not import workspace'); });
    function now(w) { return w.webContents.executeJavaScript('performance.now()'); }
    for (let rep = 0; rep < 3; rep++) {
        calls = [];mark('start-window-'+rep);
        win = new BrowserWindow({ show: false, width: 1380, height: 780, useContentSize: true, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false, preload: path.join(bundle, 'preload.cjs') } });
        const wc = win.webContents, js = s => wc.executeJavaScript(s).catch(async (e) => { console.error('Failed JS:', s, 'Renderer:', (await wc.executeJavaScript('document.body.innerText')).slice(0, 1000)); throw e; });
        wc.on('console-message', ev => { if (ev.level === 'error')
            failures.push(ev.message); });
        wc.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_, cb) => cb({ cancel: true }));
        const wait = s => js('(async()=>{let t=performance.now();while(!(' + s + ')){if(performance.now()-t>12000)throw Error("Timeout "+' + JSON.stringify(s) + ');await new Promise(r=>setTimeout(r,8));}return performance.now()})()');
        const click = s => js('(()=>{const t=performance.now();document.querySelector(' + JSON.stringify(s) + ').click();return t})()');
        const counts = () => js('({nodes:document.querySelectorAll(".gh-point").length,paths:document.querySelectorAll(".gh-lines path").length,dom:document.querySelectorAll(".gh-dialog *").length,files:document.querySelectorAll(".gh-files li").length,rows:document.querySelector(".gh-files-head b")?.textContent,width:document.querySelector(".gh-scroll").scrollWidth,height:document.querySelector(".gh-scroll").scrollHeight})');
        async function shot(name) {mark('shot-'+name); await js('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))'); await sleep(250); let last; const handler = (_, d, img) => { if (!img.isEmpty())
            last = img; }; wc.on('paint', handler); try {
            wc.invalidate();
            for (let j = 0; j < 30 && !last; j++)
                await sleep(40);
            wc.invalidate();
            await sleep(150);
            const img = last || await win.capturePage();
            if (img.isEmpty())
                throw Error('Empty screenshot');
            fs.writeFileSync(path.join(bundle, size + '-' + name + '.png'), img.toPNG());
        }
        finally {
            wc.removeListener('paint', handler);
        } }
        await win.loadFile(path.join(bundle, 'index.html'));
        await wait('!!document.querySelector(".ws-history") || document.querySelectorAll("#root button").length===2');
        await js('window.__tasks=[];if(PerformanceObserver.supportedEntryTypes.includes("longtask"))new PerformanceObserver(x=>window.__tasks.push(...x.getEntries().map(e=>e.duration))).observe({entryTypes:["longtask"]})');
        const start = await js('(()=>{const t=performance.now();(document.querySelector(".ws-history") || document.querySelectorAll("#root button")[1]).click();return t})()');
        await wait('document.querySelector(".gh-files-head b") && document.querySelector(".gh-point.head")');
        const openMs = (await now(win)) - start, initial = await counts();
        const modern = await js('!!document.querySelector(".gh-older")');
        if (rep === 0 && size === '200')
            await shot('overview');
        const samples = [];
        const memorySnapshot = async stage => {
            const {usedSize}=await wc.debugger.sendCommand('Runtime.getHeapUsage');
            const processes=app.getAppMetrics().filter(p=>p.pid===process.pid||p.pid===wc.getOSProcessId()).map(p=>({role:p.pid===process.pid?'main':'renderer',workingSetKiB:p.memory.workingSetSize,peakWorkingSetKiB:p.memory.peakWorkingSetSize,privateKiB:p.memory.privateBytes}));
            samples.push({stage,jsUsedBytes:usedSize,processes});
        };
        wc.debugger.attach('1.3'); await memorySnapshot('opened');
        mark('first-page-gestures');const firstFrames = await js('(' + require('./scale-gestures.cjs').toString() + ')()');
        mark('paging');const pageMs = [];
        const ids = new Set(await js('Array.from(document.querySelectorAll(".gh-point"),e=>e.dataset.oid)'));
        for (let page = 1; page < 8; page++) {
            const t = await click(modern ? '.gh-older' : '.gh-caption button');
            const seen = modern ? 'Number(document.querySelector(".gh-canvas")?.dataset.offset)===' + page * 48 : 'document.querySelectorAll(".gh-point").length===' + ((page + 1) * 48);
            await wait(seen);
            pageMs.push((await now(win)) - t);
            for (const id of await js('Array.from(document.querySelectorAll(".gh-point"),e=>e.dataset.oid)'))
                ids.add(id);
        }
        mark('deep-gestures');const deep = await counts(), series = await js(`(async()=>{const box=document.querySelector('.gh-scroll'),times=[],zoom=[];let last=await new Promise(requestAnimationFrame);for(let i=0;i<90;i++){box.scrollLeft=Math.max(0,box.scrollWidth-box.clientWidth-(i*37)%(Math.max(1,box.scrollWidth-box.clientWidth)));if(i%10===0){let t=performance.now();document.querySelectorAll('.gh-zoom button')[i%20===0?1:0].click();await new Promise(requestAnimationFrame);zoom.push(performance.now()-t)}let fresh=await new Promise(requestAnimationFrame);times.push(fresh-last);last=fresh}return {times,zoom}})()`);
        const transport = calls.filter(c => c.ch === 'project:history');
        let beyond = false, branchLocated = false, clipped = false, selectedMs = null, wsMatched = null;
        const detailCallsToPage8 = calls.filter(x => x.ch === 'project:history-detail').length;
        const historyCalls = transport.length, historyBytes = transport.reduce((a, c) => a + c.bytes, 0);
        if (modern) {
            await click('.gh-older');
            await wait('Number(document.querySelector(".gh-canvas")?.dataset.offset)===384');
            beyond = true;
            await click('.gh-scope-toggle');
            await wait('document.querySelector(".gh-scope-input")');
            await wait('document.querySelectorAll(".gh-scope-item").length>2');
            if (rep === 0 && size === '200')
                await shot('branch-catalog');
            await js(`(()=>{let i=document.querySelector('.gh-scope-input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(meta.oldName)});i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
            await wait('Array.from(document.querySelectorAll(".gh-scope-item")).some(x=>x.dataset.tip===' + JSON.stringify(meta.oldTip) + ')');
            if (rep === 0 && size === '200')
                await shot('branch-search');
            const t = await click('.gh-scope-item[data-tip="' + meta.oldTip + '"]');
            await wait('document.querySelector(".gh-point.selected")?.dataset.oid===' + JSON.stringify(meta.oldTip));
            selectedMs = (await now(win)) - t;
            await wait('Array.from(document.querySelectorAll(".gh-files li")).some(e=>e.textContent.includes("fixture-19.txt"))');
            branchLocated = true;
            if (rep === 0 && size === '200') {
                await shot('branch-history');
                win.setContentSize(640, 760);
                await sleep(200);
                await shot('narrow');
                clipped = await js('document.documentElement.scrollWidth>innerWidth ||document.querySelector(".gh-dialog").scrollWidth>document.querySelector(".gh-dialog").clientWidth');
            }
        }
        else {
            beyond = await js('!!document.querySelector(".gh-caption button")');
        }
        const tasks = await js('window.__tasks'), res = { rep, openMs, initial, deep, pageMs, firstFrames, detailCallsToPage8, historyCalls, historyBytes, beyond, branchLocated, selectedMs, narrowOverflow: clipped, frameMs: series.times, zoomNextFrameMs: series.zoom, longTasks: tasks };
        await memorySnapshot('after-navigation'); wc.debugger.detach();
        if(process.env.GH_QA_VERIFY_ANCHOR==='1' && rep===0 && size==='200'){
            const before=calls.length;
            const anchor=await js(`(async()=>{const s=document.querySelector('.gh-scroll'),btns=document.querySelectorAll('.gh-zoom button'),f=()=>new Promise(requestAnimationFrame);for(let i=0;i<5&&!btns[0].disabled;i++){btns[0].click();await f()}btns[1].click();await f();s.scrollLeft=2016;await f();await f();const x=s.scrollLeft+s.clientWidth/2;btns[0].click();await f();await f();const expected=78+(x-78)*.76,actual=s.scrollLeft+s.clientWidth/2;return {expected,actual,error:Math.abs(expected-actual)}})()`);
            assert.ok(anchor.error<=2,JSON.stringify(anchor));
            assert.equal(calls.length,before,'pan/zoom must not call Git');
            res.zoomAnchor=anchor;res.panZoomIpc=0;await shot('overview-zoom-narrow');
            wc.debugger.attach('1.3');
            const a=await js(`(()=>{const s=document.querySelector('.gh-scroll'),r=s.getBoundingClientRect();for(let y=r.top+6;y<r.bottom-6;y+=8)for(let x=r.left+210;x<r.right-10;x+=10){const e=document.elementFromPoint(x,y);if(e&&s.contains(e)&&!e.closest('button'))return {x,y,left:s.scrollLeft}}throw Error('No blank graph surface')})()`);
            const mouse=(type,x,button,buttons)=>wc.debugger.sendCommand('Input.dispatchMouseEvent',{type,x,y:a.y,button,buttons,clickCount:type==='mouseMoved'?0:1});
            await mouse('mousePressed',a.x,'left',1);await mouse('mouseMoved',a.x-88,'none',1);await mouse('mouseReleased',a.x-88,'left',0);
            const dragged=await js("document.querySelector('.gh-scroll').scrollLeft");assert.ok(Math.abs(dragged-a.left-88)<=1,JSON.stringify({dragged,a}));
            res.nativeDragDelta=dragged-a.left;assert.equal(calls.length,before);wc.debugger.detach();
        }
        res.memory=samples;res.v8OldSpaceBudgetMiB=process.env.GH_QA_LOW_MEMORY==='1'?96:null;
        stats.push(res);
        console.log('Result', size, rep, 'open', openMs.toFixed(1), 'deep', JSON.stringify(deep), 'page ms', pageMs.map(Math.round), 'bytes', historyBytes, 'beyond', beyond);
        mark('destroy');win.destroy();
        win = null;
    }
    const out = { variant, size, environment: { electron: process.versions.electron, chrome: process.versions.chrome, os: os.version(), cpu: os.cpus()[0].model, window: '1380x780 CSS pixels, offscreen software rendering' }, fixture: meta, stats,timeline, errors: failures };
    fs.writeFileSync(path.join(bundle, size + '-raw.json'), JSON.stringify(out, null, 2));
    assert.deepEqual(failures, []);
    app.exit(0);
}).catch(e => { console.error(e); app.exit(1); });
