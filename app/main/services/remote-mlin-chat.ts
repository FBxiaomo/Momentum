import { z } from "zod";
import type { RemoteCommandEnvelope } from "../../shared/remote-protocol";

export type MobileChatPeer = Readonly<{ name: string }>;
type Reply = { turn: string; state: "running" | "completed" | "failed"; reply?: string };
type Access = { until: number; seen: Set<string>; latest?: Reply };
const lifetime = 15 * 60_000;
const message = z.object({ turn: z.string().uuid(), text: z.string().trim().min(1).max(12_000) }).strict();
function denied(): never {
  throw Object.assign(new Error("请在电脑端允许此手机使用 Mlin。"), { code: "MLIN_ACCESS_REQUIRED" });
}

/** 授权绑定本次已认证的 App 连接，而非可重用的设备名。只返回这部手机发起的当前轮次。 */
export class RemoteMlinChat {
  private readonly grants = new WeakMap<MobileChatPeer, Access>();
  private readonly pending = new WeakMap<MobileChatPeer, object>();
  private prompting = false;
  private readonly lastRequest = new Map<string, number>();

  constructor(private readonly deps: {
    peer: (device: string, connection: string) => MobileChatPeer | undefined;
    confirm: (name: string) => Promise<boolean>;
    run: (text: string, authorized: () => boolean) => Promise<string>;
    now?: () => number;
  }) {}

  async handle(device: string, command: RemoteCommandEnvelope) {
    const { connectionId, payload } = command;
    const current = () => this.deps.peer(device, connectionId);
    const peer = current();
    if (!peer || command.projectId !== undefined || command.sessionId !== undefined) return denied();
    const now = this.deps.now ?? Date.now;
    const name = payload.command;
    if (name === "mlin.chat.close") {
      this.grants.delete(peer);
      this.pending.delete(peer);
      return { authorized: false };
    }

    let access = this.grants.get(peer);
    if (access && access.until <= now()) {
      this.grants.delete(peer);
      access = undefined;
    }
    if (name === "mlin.chat.authorize" && !access) {
      const start = now();
      for (const [key, timestamp] of this.lastRequest) if (start - timestamp >= 15_000) this.lastRequest.delete(key);
      if (this.prompting || this.lastRequest.has(device)) throw Error("请稍后再请求电脑确认。");
      this.lastRequest.set(device, start);
      this.prompting = true;
      const attempt = {};
      this.pending.set(peer, attempt);
      try {
        const approved = await this.deps.confirm(peer.name);
        if (!approved || current() !== peer || this.pending.get(peer) !== attempt || now() - start >= 50_000) return denied();
        access = { until: now() + lifetime, seen: new Set() };
        this.grants.set(peer, access);
      } finally {
        this.prompting = false;
        this.pending.delete(peer);
      }
    }
    if (!access) {
      if (name === "mlin.chat.status") return { authorized: false };
      return denied();
    }
    const grant = access;
    const valid = () => this.grants.get(peer) === grant && current() === peer && now() < grant.until;
    if (name === "mlin.chat.send") {
      const input = message.safeParse(payload.data);
      if (!input.success) throw Error("请输入不超过 12000 字的消息。");
      const { turn, text } = input.data;
      if (!grant.seen.has(turn)) {
        if (grant.latest?.state === "running") throw Error("上一条消息仍在处理中。");
        if (grant.seen.size >= 200) throw Error("请结束此次授权后重新连接。");
        grant.seen.add(turn);
        grant.latest = { turn, state: "running" };
        // 回执和工作分开。长任务不会让手机请求超时或令手机重复发出写操作。
        void Promise.resolve().then(() => {
          if (!valid()) return denied();
          return this.deps.run(text, valid);
        }).then((answer) => {
          if (valid() && grant.latest?.turn === turn) {
            const reply = answer.trim() || "本轮没有文本回复，请到电脑端查看。";
            grant.latest = { turn, state: "completed", reply: reply.length > 100_000
              ? reply.slice(0, 100_000) + "\n（长回复已省略部分内容，请在电脑端查看。）" : reply };
          }
        }).catch(() => {
          if (valid() && grant.latest?.turn === turn) grant.latest = { turn, state: "failed" };
        });
      } else if (grant.latest?.turn !== turn) {
        throw Error("该条消息已处理，请查看电脑端记录。");
      }
    } else if (name !== "mlin.chat.status" && name !== "mlin.chat.authorize") return denied();
    if (!valid()) return denied();
    return { authorized: true, remainingMs: grant.until - now(), latest: grant.latest };
  }
}
