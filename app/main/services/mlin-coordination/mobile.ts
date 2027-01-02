import { randomUUID } from "node:crypto";
import type { MobileChatPeer } from "../remote-mlin-chat";
import type { MlinCoordinationStore } from "./store";
import type { MlinCoordinationProjection } from "./projection";

export type RemoteText = (text: string, valid: () => boolean, previous?: { question: string; answer: string }) => Promise<string>;
type MobileHost = {
  store: MlinCoordinationStore;
  projection: MlinCoordinationProjection;
  text: RemoteText;
  confirm: (detail: string, signal: AbortSignal) => Promise<boolean>;
};

/** 配对只允许对话。手机统计请求须由电脑逐次指定范围，仅返回数字，不向外部模型转交统计或目录。 */
export class MlinMobileAssistant {
  private readonly context = new WeakMap<MobileChatPeer, { question: string; answer: string }>();
  private readonly selections = new WeakMap<MobileChatPeer, { projectRef: string; expires: number; generation: number }>();
  private confirming = false;

  constructor(private readonly host: MobileHost) {}

  async run(text: string, valid: () => boolean, peer: MobileChatPeer) {
    const active = () => peer.authorized && valid();
    if (!active()) throw Error("设备授权已失效");
    const stats = /(?:多少|几个|几条|数量|统计|进度|状态).{0,12}(?:会话|对话)|(?:会话|对话).{0,12}(?:多少|几个|几条|数量|统计|进度|状态)|how many (?:sessions|conversations)/iu.test(text);
    if (!stats) {
      const answer = await this.host.text(text, active, this.context.get(peer));
      if (!active()) throw Error("设备授权已失效");
      this.context.set(peer, { question: text.slice(0, 2000), answer: answer.slice(0, 4000) });
      return answer;
    }

    const { store, projection } = this.host;
    if (!store.isAuditWritable() || store.isRevoked({ tool: "mlin_sessions" })) throw Error("无法核对授权");
    const generation = store.getGeneration();
    const projects = projection.listGrantableProjects();
    const matches = projects.filter(p => text.toLowerCase().includes(p.displayName.toLowerCase()));
    const previous = this.selections.get(peer);
    const usePrevious = !matches.length && /(?:该|这个|刚才|上述|它的|那个)项目/.test(text) &&
      previous && previous.expires > Date.now() && previous.generation === generation;
    const target = matches.length === 1 ? matches[0] : usePrevious ? projects.find(p => p.projectRef === previous.projectRef) : undefined;
    if (!target) return "请指定一个完整的项目名称，电脑确认后才能查看会话统计。";
    if (this.confirming) return "电脑正在确认其他请求，请稍后重试。";
    const stillCurrent = () => active() && store.getGeneration() === generation && store.isAuditWritable() &&
      !store.isRevoked({ tool: "mlin_sessions" }) && projection.listGrantableProjects().some(p =>
        p.projectRef === target.projectRef && p.displayName === target.displayName);
    const phone = peer.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").slice(0, 64);
    const detail = ["设备  " + phone + " · " + peer.challenge.slice(0, 6).toUpperCase(), "项目  " + target.displayName,
      "仅向这部手机返回本次未归档会话总数、运行数和等待数，不含标题、正文或文件。"].join("\n");
    this.confirming = true;
    const signal = AbortSignal.timeout(45_000);
    try {
      const approved = await this.host.confirm(detail, signal);
      if (signal.aborted || !stillCurrent()) throw Error("连接或授权已变化");
      store.recordAudit({ principalKind: "desktop-window", tool: "mlin_sessions", action: "approval_decide",
        targetRef: target.projectRef, outcome: approved ? "allowed" : "denied", reasonCode: approved ? "ok" : "denied_by_user" });
      if (!approved) return "电脑未允许本次查询。";
    } finally { this.confirming = false; }

    // 每次批准使用独立、随机、不会复用的主体。即使进程退出也不能凭同名设备恢复该许可。
    const grant = store.createGrant({ capability: "sessions", principalKind: "mobile-app", deviceId: randomUUID(),
      projectRef: target.projectRef, includeArchived: false, includeTitles: false, maxMessages: 1, maxChars: 100, ttlMinutes: 1 }, "desktop-window");
    let summary;
    try {
      summary = await projection.listSessions({ projectRef: target.projectRef, grant, mode: "summary" });
      if (!stillCurrent() || !store.isGrantStillValid(grant.id)) throw Error("设备授权已失效");
      store.recordAudit({ principalKind: "mobile-app", action: "read_query", tool: "mlin_sessions",
        targetRef: target.projectRef, outcome: summary.complete ? "allowed" : "unavailable", reasonCode: summary.complete ? "ok" : "read_failed" });
    } finally { store.revokeGrant(grant.id, "desktop-window"); }
    if (!active() || !summary.complete || summary.status !== "ok") return "暂时无法核实完整的会话统计。";
    this.selections.set(peer, { projectRef: target.projectRef, expires: Date.now() + 300_000, generation: store.getGeneration() });
    return target.displayName + " 有 " + summary.unarchivedCount + " 条未归档会话，其中 " +
      summary.runningCount + " 条运行中，" + summary.waitingCount + " 条等待回答。";
  }
}
