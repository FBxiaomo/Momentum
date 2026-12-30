import { app, BrowserWindow } from "electron";
import type { SquadRuntime } from "./runtime";

// No preload, IPC or remote resources. Only a text snapshot of the current group is displayed.
const page = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';style-src 'unsafe-inline'">
<title>Squad Live</title><style>
:root{color-scheme:light dark}body{font:13px/1.6 'Segoe UI','Microsoft YaHei UI',sans-serif;
margin:10px 16px;color:light-dark(#222,#eee);background:light-dark(#fafafa,#191919)}
section{display:grid;grid-template-columns:1fr auto;gap:3px 10px;border-bottom:1px solid #8883;padding:10px 0}
b,p{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}span{color:light-dark(#674898,#c4acef)}
p{margin:0;grid-column:1/-1;opacity:.78}section[data-state=question] span,section[data-state=blocked] span{color:light-dark(#925518,#f1b472)}
</style></head><body></body></html>`;
const labels: Record<string,string> = { question:"待你确认",paused:"已暂停",tool:"操作中",open:"主持中",discuss:"讨论中",inspect:"检查中",
  plan:"决策中",answer:"回应中",execute:"执行中",challenge:"独立核对中",review:"审查中",final:"总结中",chat:"回复中",queued:"排队中",running:"执行中",
  done:"已完成",blocked:"受阻",cancelled:"已取消",idle:"等待中" };

export class SquadMonitor {
  private window?: BrowserWindow;
  private timer?: ReturnType<typeof setTimeout>;
  private last = "";
  constructor(private read: () => ReturnType<SquadRuntime["monitor"]>) {}
  async show(owner: BrowserWindow) {
    if (this.window && !this.window.isDestroyed()) {
      this.window.show();
      return;
    }
    const win = this.window = new BrowserWindow({
      title:"Squad Live", width:360, height:330, minWidth:290, minHeight:150, alwaysOnTop:true,
      autoHideMenuBar:true, show:false, webPreferences:{ sandbox:true, nodeIntegration:false, contextIsolation:true },
    });
    const dispose = () => { if (!win.isDestroyed()) win.destroy(); };
    owner.once("closed", dispose);
    win.once("closed", () => {
      owner.removeListener("closed", dispose);
      if (this.window === win) {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.window = undefined;
        this.last = "";
      }
    });
    win.webContents.setWindowOpenHandler(() => ({ action:"deny" }));
    win.webContents.on("will-navigate", event => event.preventDefault());
    win.on("restore", () => this.changed());
    try {
      await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(page));
      if (win.isDestroyed()) return;
      await this.refresh(win);
      if (!win.isDestroyed()) win.showInactive();
    } catch { dispose(); throw Error("SQUAD_MONITOR"); }
  }
  changed() {
    const win = this.window;
    if (!win || win.isDestroyed() || this.timer || win.isMinimized() || win.webContents.isLoading()) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!win.isDestroyed()) void this.refresh(win).catch(() => { if (!win.isDestroyed()) win.destroy(); });
    }, 320);
  }
  private async refresh(win: BrowserWindow) {
    const zh = app.getLocale().startsWith("zh");
    const rows = this.read().map(({name,status,detail}) => [name,status,zh ? labels[status] ?? status : status,detail]);
    if (!rows.length) rows.push(["Squad", "idle", zh ? "暂无运行中的任务" : "No active run", ""]);
    const snapshot = JSON.stringify(rows);
    if (snapshot === this.last) return;
    this.last = snapshot;
    await win.webContents.executeJavaScriptInIsolatedWorld(1001, [{code:`{
      const rows = ${snapshot};
      document.body.replaceChildren(...rows.map(([name,state,label,detail]) => {
        const row = document.createElement('section');
        row.dataset.state = state;
        for(const [tag,value] of [['b',name],['span',label],['p',detail]]) {
          if(!value) continue;
          const el = document.createElement(tag);
          el.textContent = el.title = value;
          row.append(el);
        }
        return row;
      }));
    }`}]);
  }
  close() { if (this.window && !this.window.isDestroyed()) this.window.destroy(); }
}
