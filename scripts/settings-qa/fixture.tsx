// The settings renderer, store and controls are production components; native settings I/O is memory-only.
import { createRoot } from "react-dom/client";
import { SettingsDialog } from "@/components/SettingsDialog";
import { ToastHost, toast, toastError } from "@/components/ui/Toast";
import { uiI18n } from "@/lib/i18n";
import "@/index.css";
const writes: string[] = [];
let importAttempts = 0;
const storage: Record<string, unknown> = { theme: "dark" };
Object.assign(window, {
  electronAPI: { platform: "win32", settings: { get: async () => ({ ...storage }),
    piImport: async () => { if (++importAttempts === 1) throw Error("目录暂不可用（离线验证）"); return { found: false, skippedMcpServers: [] }; },
    set: async (key: string, value: unknown) => { storage[key] = value; writes.push(key); },
  } },
  settingsEvidence: { writes, toast, toastError },
});
await uiI18n.changeLanguage("zh-CN");
createRoot(document.getElementById("root")!).render(<><SettingsDialog open initialTab="notifications" onClose={() => {}} /><ToastHost /></>);
