// Isolated real chat renderer, synthetic input and tool events only.
import { createRoot } from "react-dom/client";
import { WorkspaceChatPanel } from "@/components/ChatPanel";
import { useChatStore } from "@/stores/chat-store";
import "./bench.css";

const sid = "xmo-idle-fixture", run = "fixture-run", noop = () => {};
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let receive: ((e: unknown) => void) | undefined, exit: ((e: unknown) => void) | undefined;
const agent = new Proxy({
  busyState: async () => ({ busy: false, running: false, compacting: false, chatId: run, pendingAsks: [] }),
  getBufferedStream: async () => [], getDelegations: async () => [], readChatQueue: async () => [],
  getThinkingLevels: async () => null, getModelThinkingSupport: async () => null, getModelInfo: async () => null,
  onStream: (fn: typeof receive) => { receive = fn; return () => { receive = undefined; }; },
  onExit: (fn: typeof exit) => { exit = fn; return () => { exit = undefined; }; },
}, { get: (target, key: string) => Reflect.get(target, key) ?? (key.startsWith("on") ? () => noop : undefined) });
window.electronAPI = {
  platform: "win32", agent,
  conv: { messages: async () => [{ uuid: "seed", type: "user", message: { timestamp: 1000, content: "idle-fixture" } }] },
  provider: {}, project: { hasGit: async () => false, interrupted: async () => [] },
  sessionCache: { read: async () => null, write: async () => {} },
  composerDrafts: { read: async () => "", save: async () => {} },
  todos: { list: async () => ({ ok: true, data: [] }), onChanged: () => noop },
} as typeof window.electronAPI;
function check(ok: unknown, what: string): asserts ok { if (!ok) throw Error(what); }
async function until(fn: () => unknown, name: string, ms = 6500) {
  const start = performance.now();
  while (performance.now() - start < ms) { if (fn()) return; await delay(25); }
  check(false, name);
}
const avatar = () => document.querySelector<SVGSVGElement>(".chat-live-identity .momentum-mark");
const finite = () => avatar()?.getAnimations({ subtree: true }).filter(a => a instanceof CSSAnimation && a.animationName.startsWith("mom-idle-")) ?? [];
const bounds = () => {
  const r = document.querySelector(".chat-live-identity .mint-avatar")!.getBoundingClientRect();
  return [r.x,r.y,r.width,r.height];
};
window.runBench = async () => {
  const root = createRoot(document.querySelector("#root")!);
  const random = Math.random;
  Math.random = () => 0; // deterministic first spontaneous choice, no provider call
  document.documentElement.dataset.perfTier = "full";
  const render = (active: boolean) => root.render(<WorkspaceChatPanel sessionId={sid} tabId="idle" projectPath="/fixture" active={active}/>);
  const send = (type: string, fields: Record<string, unknown> = {}) => receive!({ sessionId: sid, chatId: run, type, ...fields });
  try {
    render(true);
    await until(() => receive && exit && useChatStore.getState().messagesBySession[sid]?.length && avatar(), "chat identity not mounted");
    check(finite().length === 0, "animations during quiet rest");
    const before = bounds();
    await until(() => avatar()?.dataset.idleMotion === "breathe", "spontaneous breathing didn't start");
    let motion = finite()[0];
    check(motion, "real CSS animation missing");
    motion.currentTime = 1380;
    await delay(20);
    const mid = getComputedStyle(avatar()!.querySelector(".mom-idle-whole")!).transform;
    check(mid.includes("1.03"), "breathing pose missing: " + mid);
    check(JSON.stringify(before) === JSON.stringify(bounds()), "avatar layout moved");
    // Working state interrupts a real mid-pose animation before it can overlap.
    send("turn_start");
    await until(() => avatar()?.dataset.state === "playing", "did not enter thinking");
    check(!avatar()?.dataset.idleMotion && finite().length === 0, "idle leaked into thinking");
    send("tool_progress", { toolCallId: "test-tool", toolName: "bash", toolArgs: { command: "echo fixture" } });
    await until(() => avatar()?.dataset.activity === "run", "original tool animation missing");
    check(!avatar()?.dataset.idleMotion && finite().length === 0, "idle leaked into tool");
    send("tool_done", { toolCallId: "test-tool", toolName: "bash" });
    send("turn_end", { outcome:"completed", timestamp:2000 }); exit!({ runId: run, sessionId: sid });
    await until(() => avatar()?.dataset.state === "idle" && avatar()?.querySelector(".mom-idle-pulse"), "did not return from completed state", 9000);
    // Motion must not begin until the visible identity has been idle; hover can respond now.
    await delay(150);
    avatar()!.dispatchEvent(new PointerEvent("pointerenter"));
    await until(() => avatar()?.dataset.idleMotion === "greet", "hover response missing");
    check(finite().length === 1, "response missing or stacked");
    await until(() => !avatar()?.dataset.idleMotion && finite().length === 0, "greeting did not settle");
    document.documentElement.dataset.perfTier = "lite";
    await delay(4200);
    check(!avatar()?.dataset.idleMotion && finite().length === 0,"lite mode played idle motion");
    document.documentElement.dataset.perfTier = "full";
    await delay(100);
    avatar()!.dispatchEvent(new PointerEvent("pointerenter"));
    await until(() => avatar()?.dataset.idleMotion === "greet", "motion didn't resume after lite mode");
    // Intersecting is revoked when the chat gets hidden; no queued action leaks.
    const shell = document.querySelector<HTMLElement>("#root")!;
    shell.style.visibility = "hidden"; shell.style.display = "none";
    await until(() => !avatar()?.dataset.idleMotion && finite().length === 0,"offscreen avatar kept playing");
    shell.style.visibility = ""; shell.style.display = "flex";
    await delay(150);
    render(false);
    await delay(4200);
    check(!avatar()?.dataset.idleMotion && finite().length === 0,"inactive tab played idle effects");
    return { observed: ["quiet rest: 0 animations", "spontaneous breathing", "unchanged 28px avatar bounds", "thinking and tool override", "completion returns to idle", "hover response settles", "lite tier stop/resume", "hidden and inactive tab stop"], avatarBounds: before, breathingMatrix: mid, quietAnimations: 0 };
  } finally { root.unmount(); Math.random = random; }
};

