// Run the chat renderer in an isolated Electron window with synthetic data only.
const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const dir = process.argv[2];
app.setPath("userData", dir);
app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: { backgroundThrottling: false, sandbox: true, offscreen: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] },
    (_, done) => done({ cancel: true }));
  win.webContents.on("console-message", event => {
    if (event.level === "error" || event.message?.startsWith("bench")) console.error(event.message);
  });
  const timeout = setTimeout(() => { console.error("Renderer timed out"); app.exit(2); }, 45000);
  win.webContents.setFrameRate(60);
  await win.loadFile(path.join(dir, "index.html"));
  const result = await win.webContents.executeJavaScript("window.runBench()");
  console.log(JSON.stringify(result, null, 2));
  clearTimeout(timeout);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
