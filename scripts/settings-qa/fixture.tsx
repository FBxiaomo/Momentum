// The settings renderer, store and controls are production components; native settings I/O is memory-only.
import { createRoot } from "react-dom/client";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ToastHost, toast, toastError } from "@/components/ui/Toast";
import { uiI18n } from "@/lib/i18n";
import "@/index.css";
import "@/labs-new-ui.css";
import "@/context-meter.css";
import "@/fluid-frost.css";
import { ContextUsageIndicator } from "@/components/ContextUsageIndicator";
import { LiveStatusText } from "@/components/LiveStatusText";
const writes: string[] = [];
let importAttempts = 0;
const storage: Record<string, unknown> = { theme: "dark" };
Object.assign(window, {
  electronAPI: { platform: "win32", settings: { get: async () => ({ ...storage }),
    piImport: async () => { if (++importAttempts === 1) throw Error("目录暂不可用（离线验证）"); return { found: false, skippedMcpServers: [] }; },
    set: async (key: string, value: unknown) => { storage[key] = value; writes.push(key); },
  } },
  settingsEvidence: { writes, storage, toast, toastError },
});
await uiI18n.changeLanguage("zh-CN");
createRoot(document.getElementById("root")!).render(<><div id="appearance-probe" style={{position:"absolute",visibility:"hidden",pointerEvents:"none"}} aria-hidden="true"><ContextUsageIndicator compacting={false} ctxPct={46} label="Context 46%" onClick={()=>{}}/><LiveStatusText text="Actual tool status" serif={false}/></div><SettingsDialog open initialTab="notifications" onClose={() => {}} /><ToastHost /></>);
