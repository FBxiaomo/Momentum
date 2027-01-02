import { z } from "zod";
import type { RemoteCommandEnvelope } from "../../shared/remote-protocol";
import type { RemoteTerminalService } from "./remote-terminal-service";

export type MobileChatPeer = Readonly<{ name: string; authorized: boolean; challenge: string }>;
type Reply = { turn: string; state: "running" | "completed" | "failed"; reply?: string };
type Turns = { seen: Set<string>; latest?: Reply };
const status = z.object({ scope: z.literal("pairing") }).strict();
const control = z.object({ challenge: z.string().uuid() }).strict();
const message = control.extend({ turn: z.string().uuid(), text: z.string().trim().min(1).max(12_000) });
function denied(): never {
  throw Object.assign(new Error("请在电脑端允许此手机使用 Mlin。"), { code: "MLIN_ACCESS_REQUIRED" });
}

/** 许可随配对保存，正文与待确认请求仅属于当前连接的这一轮授权。 */
export class RemoteMlinChat {
  private readonly turns = new WeakMap<MobileChatPeer, Turns>();
  private prompting = false;
  private readonly lastRequest = new Map<string, number>();

  constructor(private readonly deps: {
    devices: Pick<RemoteTerminalService, "mlinChatPeer" | "setMlinChatAuthorized">;
    confirm: (name: string, code: string) => Promise<boolean>;
    run: (text: string, authorized: () => boolean, peer: MobileChatPeer) => Promise<string>;
    now?: () => number;
  }) {}

  async handle(device: string, command: RemoteCommandEnvelope) {
    const { connectionId, payload } = command;
    const current = () => this.deps.devices.mlinChatPeer(device, connectionId);
    const peer = current();
    if (!peer || command.projectId !== undefined || command.sessionId !== undefined) return denied();
    const now = this.deps.now ?? Date.now;
    const name = payload.command;
    const scope = "pairing";
    const challenge = peer.challenge;
    if (name === "mlin.chat.status") {
      if (!status.safeParse(payload.data).success) {
        throw Object.assign(Error("请更新手机端 Momentum 后使用 Mlin 设备授权。"), { code: "MLIN_UPDATE_REQUIRED" });
      }
      return { scope, challenge, authorized: peer.authorized, latest: peer.authorized ? this.turns.get(peer)?.latest : undefined };
    }
    // connectionId 由客户端选择。写命令还必须带回本次加密状态查询中的电脑随机值。
    const send = name === "mlin.chat.send" ? message.safeParse(payload.data) : undefined;
    if (send && !send.success) throw Error("请输入不超过 12000 字的消息。");
    const data = send?.data ?? control.safeParse(payload.data).data;
    if (!data || data.challenge !== challenge) return denied();
    if (name === "mlin.chat.close") {
      this.deps.devices.setMlinChatAuthorized(device, peer, false);
      return { scope, authorized: false };
    }

    if (name === "mlin.chat.authorize" && !peer.authorized) {
      const start = now();
      for (const [key, timestamp] of this.lastRequest) if (start - timestamp >= 15_000) this.lastRequest.delete(key);
      if (this.prompting || this.lastRequest.has(device)) throw Error("请稍后再请求电脑确认。");
      this.lastRequest.set(device, start);
      this.prompting = true;
      try {
        const approved = await this.deps.confirm(peer.name, challenge.slice(0, 6).toUpperCase());
        if (!approved || current() !== peer || now() - start >= 50_000) return denied();
        this.deps.devices.setMlinChatAuthorized(device, peer, true);
        return { scope, authorized: true };
      } finally {
        this.prompting = false;
      }
    }
    if (!peer.authorized) return denied();
    const valid = () => current() === peer;
    const grant: Turns = this.turns.get(peer) ?? { seen: new Set() };
    if (send?.success) {
      const { turn, text } = send.data;
      if (!grant.seen.has(turn)) {
        if (grant.latest?.state === "running") throw Error("上一条消息仍在处理中。");
        if (grant.seen.size >= 200) throw Error("本次连接的消息已达上限，请重新连接电脑。Mlin 授权会保留。");
        this.turns.set(peer, grant);
        grant.seen.add(turn);
        grant.latest = { turn, state: "running" };
        // 回执和工作分开。长任务不会让手机请求超时或令手机重复发出写操作。
        void Promise.resolve().then(() => {
          if (!valid()) return denied();
          return this.deps.run(text, valid, peer);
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
    } else if (name !== "mlin.chat.authorize") return denied();
    if (!valid()) return denied();
    return { scope, authorized: true, latest: grant.latest };
  }
}
