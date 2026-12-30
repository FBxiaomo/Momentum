const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const dir = process.argv[2];
app.setPath("userData", path.join(dir, "profile"));
app.disableHardwareAcceleration();
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1100, height: 760, useContentSize: true, show: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  try {
    const errors = [];
    win.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_, done) => done({ cancel: true }));
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("console-message", event => {
      if (event.level === "error" || event.level === 3) { errors.push(event.message); console.error(event.message); }
    });
    const js = code => win.webContents.executeJavaScript(code, true);
    const wait = async expression => {
      for (let i = 0; i < 80; i++) {
        if (await js("Boolean(" + expression + ")")) return;
        await delay(60);
      }
      throw Error(expression + " " + await js("document.body.innerText.slice(0, 350)"));
    };
    const select = selector => "document.querySelector(" + JSON.stringify(selector) + ")";
    const click = async selector => { await wait(select(selector)); await js(select(selector) + ".click()"); };
    const type = value => js(`(() => { const e=document.querySelector(".chat-input");
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e, ${JSON.stringify(value)});
      e.dispatchEvent(new Event("input",{bubbles:true})); })()`);
    const record = async filename => {
      await js("document.fonts.ready.then(()=>true)");
      await delay(480);
      const bounds = await js(`Array.from(document.querySelectorAll(".input-card,.group-modes,.group-invite-all,.group-progress,.group-picker,.sl-page,.group-rename,.group-lineup,.sl-question,.send-btn")).flatMap(el=>{
        const b=el.getBoundingClientRect();
        if(!b.width || getComputedStyle(el).visibility==="hidden") return [];
        return b.left < -1 || b.right > innerWidth+1 || (el.matches(".input-card,.send-btn") && b.bottom > innerHeight+1)
          ? [[el.className, Math.round(b.left), Math.round(b.right), Math.round(b.bottom)]] : [];
      })`);
      fs.writeFileSync(path.join(dir, filename + ".png"), (await win.webContents.capturePage()).toPNG());
      console.log(filename, "overflow", bounds);
      assert.deepEqual(bounds, []);
      const offset = await js(`(() => {
        const send = document.querySelector(".send-btn")?.getBoundingClientRect();
        const people = document.querySelector(".group-recipients")?.getBoundingClientRect();
        return send && people ? Math.abs(send.top+send.height/2-people.top-people.height/2) : 0;
      })()`);
      assert.ok(offset < 3, "Misaligned controls " + offset);
    };
    await win.loadFile(path.join(dir, "index.html"));
    await wait(select(".group-lineup-add"));
    await delay(1050);
    await record("01-welcome");
    await click(".group-lineup-add");
    await record("02-members");
    await click(".team-edit");
    await wait(select(".group-rename"));
    await record("03-focus");
    await js("document.querySelector('.group-rename input').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))");
    await wait("!" + select(".group-rename"));
    await click('.qh-actions > [aria-haspopup="dialog"]');
    await wait("!" + select(".group-picker"));
    await click(".group-invite-all");
    await type("@所有人 审查项目文件 src/Search.tsx、src/History.tsx 和 src/Results.tsx，核对键盘操作。");
    await wait(select(".group-strategy-hint") + "?.innerText.includes('3')");
    assert.equal(await js(select(".permission-mode-trigger") + ".disabled"), true);
    await record("03-inspection");
    await click('[data-strategy="review"]');
    await wait(select(".chat-input") + ".value.startsWith('@所有人')");
    await type("@所有人 优化快捷搜索，补上键盘操作，再核对边界情况。");
    assert.equal(await js("squadFixture.actions.length"), 0);
    await record("04-review");
    await click(".send-btn");
    await wait(select(".group-progress-open"));
    assert.equal(await js("squadFixture.actions[0].strategy"), "review");
    await record("05-active");
    await click(".group-progress-open");
    await wait(select(".sl-card"));
    await wait(select('.sl-stages button[data-tone="active"]'));
    await record("06-live");
    await click(".sl-switch button:last-child");
    await record("07-assignments");
    await click("header .sl-button:last-child");
    await js("squadFixture.show('choice')");
    await wait(select(".sl-question"));
    await record("08-choice");
    win.setContentSize(360, 650);
    await type("补上空结果的处理");
    await record("08-steer");
    await type("");
    win.setContentSize(1100, 760);
    await js("squadFixture.show('done')");
    await wait(select(".group-round-fold"));
    await js("document.documentElement.dataset.theme='dark'");
    await record("09-result-full");
    await click(".group-round-fold");
    await record("10-result");
    await click(".group-round-open");
    await wait(select(".sl-card"));
    await record("11-history");
    await click(".sl-stages button:nth-child(3)");
    await wait(select(".sl-stage-entry"));
    assert.ok((await js(select(".sl-stage-entry") + ".innerText")).includes("输入法"));
    await record("11-stage");
    await click("header .sl-button:last-child");
    await js("squadFixture.show('empty')");
    await wait(select(".group-lineup"));
    win.setContentSize(375, 650);
    await click('[data-strategy="discuss"]');
    await delay(1100);
    await record("12-narrow");
    await js("squadFixture.locale('en').then(()=>true)");
    await click(".group-invite-all");
    await delay(1650);
    await record("13-english");
    await click(".group-lineup-add");
    await record("14-english-members");
    await click('.qh-actions > [aria-haspopup="dialog"]');
    await type("");
    await js("squadFixture.solo()");
    await click('[data-strategy="review"]');
    await record("15-solo");
    assert.deepEqual(errors, []);
    console.log("Squad UI checks passed");
  } finally { win.destroy(); }
}).then(() => app.exit(0)).catch(reason => { console.error(reason); app.exit(1); });
