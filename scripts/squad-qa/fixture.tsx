import { createRoot } from "react-dom/client";
import { groupRoster, type GroupMember, type SquadCall, type SquadModel, type SquadSettings, type SquadTurn } from "@shared/squad-team";
import type { SquadApi, SquadChange, SquadMessage } from "@shared/squad";
import { uiI18n } from "@/lib/i18n";
import { useSettingsStore } from "@/stores/settings-store";
import { ConfirmHost } from "@/components/ui/ConfirmDialog";
import SquadPage from "@/components/squad/SquadPage";
import "@/components/project-dock.css";
import "@/index.css";
import "@/labs-new-ui.css";
import "@/context-meter.css";
import "@/fluid-frost.css";

const models = ["DeepSeek V4.1", "Kimi K3", "Qwen 3", "GLM 5.3"];
const providers = ["DeepSeek", "Moonshot", "Qwen", "Zhipu"];
const catalog = models.map((modelName, i): SquadModel => ({
  provider: "custom-" + (1000000 + i), model: "physical-" + i, route: String(i).repeat(64),
  modelName, host: "fixture.invalid", priced: false,
}));
const configs = Object.fromEntries(catalog.map((m, i) => [m.provider, {
  id: m.provider, name: providers[i]!, model: m.model, models: [m.model], presetId: "custom", apiKey: "", createdAt: i,
}]));
const roster = catalog.slice(0, 3).map(({ provider, model, route }, i): GroupMember => ({
  provider, model, route, name: ["DeepSeek", "Kimi", "Qwen"][i]!, focus: (["design", "implement", "review"] as const)[i],
}));
const folders = [
  { key: "a".repeat(64), name: "Squad", path: "root/Squad" },
  { key: "b".repeat(64), name: "Studio", path: "root/Studio", projectId: "demo" },
];
const listeners = new Set<(event: SquadChange) => void>();
function emit(change: SquadChange) { for (const listener of listeners) listener(change); }
const spent = { tokens: 2248, usd: 0, unknown: true, estimated: false };
const start = Date.now() - 44000;
const id = crypto.randomUUID();
const ask = "@所有人 优化快捷搜索，补上键盘操作，再核对边界情况。";
const entries: [number, SquadCall["phase"], string][] = [
  [0, "plan", "@Kimi 补上方向键选择与回车确认。\n\n@Qwen 核对输入法选字、空结果和焦点恢复。"],
  [1, "execute", "已补齐方向键和回车操作。搜索结果改变时会重置高亮。"],
  [2, "challenge", "发现一处遗漏。中文输入法确认候选词时也会触发回车，需要先检查组合输入状态。"],
  [0, "review", "@Kimi 请补上输入法保护，并覆盖空结果时的回车操作。"],
  [1, "execute", "已补上组合输入保护。没有匹配结果时，回车不会跳转。"],
  [0, "final", "快捷搜索已支持 **方向键选择、回车打开、Esc 返回**。\n\n复核时发现的输入法误触也已修复。相关测试通过，仍需在真实输入法中确认。"],
];
let settings: SquadSettings = { version: crypto.randomUUID(), team: groupRoster(roster) };
let turn: SquadTurn | undefined;
let rows: SquadMessage[] = [];
let calls: SquadCall[] = [];
const actions: Parameters<SquadApi["commit"]>[0][] = [];
function show(phase: "active" | "done" | "choice" | "empty") {
  if (phase === "empty") {
    turn = undefined; rows = []; calls = []; emit({ kind: "message" }); return;
  }
  const done = phase === "done";
  const question = phase === "choice" ? { id: crypto.randomUUID(), text: "快捷搜索关闭后，焦点应该回到哪里？",
    from: "Kimi", options: ["回到编辑器", "回到触发按钮"] } : undefined;
  turn = {
    id, status: done ? "done" : "running", strategy: "review", names: roster.map(m => m.name),
    startedAt: start, endedAt: done ? start + 42350 : undefined, spent, workspace: folders[1]!.key,
    mode: "standard", question, waiting: !!question, coordinator: "DeepSeek", active: done ? [] : [{ name: "Qwen", phase: "challenge" }],
    tasks: [
      { id: "first", task: "实现搜索结果的键盘导航", name: "Kimi", after: [], status: "done", evidence: { read: 2, write: 1, command: 1 } },
      { id: "second", task: "复核输入法和空结果", name: "Qwen", readonly: true, after: ["Kimi"], status: done ? "done" : "running" },
    ],
  };
  rows = [{ id, groupRunId: id, turn, text: ask, receipts: [], createdAt: start, sequence: 1 }];
  calls = entries.slice(0, done ? entries.length : 2).map(([who, callPhase, text], i) => {
    const person = settings.team!.members[who]!;
    const at = start + i * 6500;
    const file = i === 1 || i === 4 ? [{ id: "edit:" + i, tool: "edit", path: "src/Search.tsx", label: "src/Search.tsx", state: "ok" as const,
      startedAt: at + 100, endedAt: at + 900, change: { added: 12, removed: 4, truncated: false, created: false } }] :
      i === 2 || i === 5 ? [{ id: "read:" + i, tool: "read", path: "src/Search.tsx", label: "src/Search.tsx", state: "ok" as const,
        startedAt: at + 100, endedAt: at + 900 }] : undefined;
    const callId = crypto.randomUUID();
    rows.push({ id: callId, groupRunId: id, text, createdAt: at + 2300, sequence: i + 2, receipts: [],
      speaker: { ...person, phase: callPhase, actions: file } });
    return { id: callId, role: person.role, phase: callPhase, startedAt: at, endedAt: at+2300, inputs: [], step: "chat", text, actions: file };
  });
  if (!done) calls.push({ id: "inspect", role: "specialist", step: "chat", phase: "challenge",
    startedAt: start + 26000, inputs: [] });
  emit({ kind: "message" });
}
const api: Partial<SquadApi> = {
  settings: async () => settings, catalog: async () => catalog, room: async () => ({ items: rows, more: false }),
  workspaces: async () => folders, questions: async () => ({ items: [], more: false }), questionPage: async () => 0,
  preview: async () => turn?.status === "running" ? [{ id: "inspect", name: "Qwen", phase: "challenge",
    text: "正在核对输入法选字期间的回车事件。", actions: [{ tool: "read", label: "src/Search.tsx", path: "src/Search.tsx",
      startedAt: start + 26000, state: "running" }] }] : [],
  history: async () => ({ byRole: {}, spent, more: false, runs: turn ? [{ ...turn, revision: 1, startedAt: start,
    taskId: null, team: settings.team!, roles: settings.team!.members.map(m => m.role), calls, files: [] }] : [] }),
  onChanged: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  commit: async command => {
    actions.push(command);
    if (command.kind === "members") {
      settings = { version: crypto.randomUUID(), team: groupRoster(command.members) };
      emit({ kind: "settings" });
    }
    if (command.kind === "chat") show("active");
  },
};
if (!window.electronAPI?.squad) Object.assign(window, {
  electronAPI: { platform: "win32", squad: api, voiceInput: { configured: async () => false, onConfigured: () => () => {} },
    settings: { get: async () => ({}), onChanged: () => () => {}, voiceInputConfigured: async () => false } },
  squadFixture: { show, actions, locale: (locale: string) => uiI18n.changeLanguage(locale), solo: () => {
    settings = { version: crypto.randomUUID(), team: groupRoster(roster.slice(0, 1)) }; emit({ kind: "settings" });
  } },
});
useSettingsStore.setState({ apiProviders: { current: catalog[0]!.provider, configs }, chatPermissionMode: "standard" });
void uiI18n.changeLanguage("zh-CN");
createRoot(document.getElementById("root")!).render(<main className="main-area relative h-screen">
  <div className="md-workspace-pane absolute inset-0"><SquadPage active onProject={() => {}} onProviders={() => {}} /></div>
  <ConfirmHost />
</main>);
