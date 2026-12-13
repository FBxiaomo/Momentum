import { describe, expect, it } from "vitest";
import { parseILinkJson, isStaleSessionRet } from "./client";
import {
  advanceCursor,
  contentFingerprint,
  createDedupState,
  DEDUP_MAX_ENTRIES,
  DEDUP_TTL_SECONDS,
  extractInboundText,
  isDuplicateMessage,
  isInboundUserMessage,
  quotedPrefix,
  serializeDedupState,
  splitForWechat,
  toWechatText,
} from "./message";
import { credentialsFromStatus, isLoginSuccess, nextQrStep, normalizeVerifyCode } from "./login";
import type { ILinkInboundMessage, ILinkMessageItem } from "./types";

describe("uint64 无损解析", () => {
  it("message_id / msg_id / svr_id 以字符串返回，不丢精度", () => {
    // 这个数字超过 Number.MAX_SAFE_INTEGER，直接 JSON.parse 会变成 7400000000000000000
    const raw = '{"message_id":7400000000000000001,"msg_id":7,"svr_id":7400000000000000003,"other":42}';
    const parsed = parseILinkJson<Record<string, unknown>>(raw);
    expect(parsed.message_id).toBe("7400000000000000001");
    expect(parsed.svr_id).toBe("7400000000000000003");
    expect(parsed.other).toBe(42);
  });

  it("不改写字符串内部出现的同名字段", () => {
    const raw = '{"text":"\\"message_id\\": 123"}';
    const parsed = parseILinkJson<{ text: string }>(raw);
    expect(parsed.text).toBe('"message_id": 123');
  });

  it("空响应体抛出明确错误而不是 JSON 解析的晦涩报错", () => {
    expect(() => parseILinkJson("   ")).toThrow(/空响应体/);
  });
});

describe("-2 的两种语义", () => {
  it("prepare failed / unknown error 视为会话未就绪", () => {
    expect(isStaleSessionRet(-2, 0, "prepare failed")).toBe(true);
    expect(isStaleSessionRet(-2, 0, "unknown error")).toBe(true);
    expect(isStaleSessionRet(0, -2, "Prepare Failed")).toBe(true);
  });

  it("其它 -2 是真限流，不属于会话未就绪", () => {
    expect(isStaleSessionRet(-2, 0, "rate limited")).toBe(false);
    expect(isStaleSessionRet(-2, 0, undefined)).toBe(false);
    expect(isStaleSessionRet(0, 0, "prepare failed")).toBe(false);
  });
});

describe("去重", () => {
  it("同一 message_id 在 TTL 内只通过一次", () => {
    const state = createDedupState();
    const now = 1_000_000;
    expect(isDuplicateMessage(state, "m1", now)).toBe(false);
    expect(isDuplicateMessage(state, "m1", now + 10)).toBe(true);
  });

  it("超过 TTL 后同一 id 重新放行", () => {
    const state = createDedupState();
    const now = 1_000_000;
    expect(isDuplicateMessage(state, "m1", now)).toBe(false);
    expect(isDuplicateMessage(state, "m1", now + DEDUP_TTL_SECONDS + 1)).toBe(false);
  });

  it("条数上限生效，最旧的先被淘汰", () => {
    const state = createDedupState();
    const now = 1_000_000;
    for (let index = 0; index < DEDUP_MAX_ENTRIES + 10; index += 1) {
      isDuplicateMessage(state, `m${index}`, now + index);
    }
    expect(state.order.length).toBeLessThanOrEqual(DEDUP_MAX_ENTRIES);
    // 最早的已被淘汰，因此重新出现会被当作新消息
    expect(state.messageIds["m0"]).toBeUndefined();
  });

  it("空 message_id 不参与去重（避免把整批消息误判为重复）", () => {
    const state = createDedupState();
    expect(isDuplicateMessage(state, "", 1_000)).toBe(false);
    expect(isDuplicateMessage(state, "", 1_000)).toBe(false);
  });

  it("序列化只保留 TTL 内的条目", () => {
    const state = createDedupState();
    isDuplicateMessage(state, "fresh", 10_000);
    isDuplicateMessage(state, "stale", 10_000 - DEDUP_TTL_SECONDS - 5);
    const serialized = serializeDedupState(state, 10_000);
    expect(serialized).toHaveProperty("fresh");
    expect(serialized).not.toHaveProperty("stale");
  });

  it("内容指纹纳入 create_time_ms：同文本不同时间不误判，重发则命中", () => {
    const a = contentFingerprint("peer", "你好", 1000);
    const b = contentFingerprint("peer", "你好", 2000);
    const resend = contentFingerprint("peer", "你好", 1000);
    expect(a).not.toBe(b);
    expect(a).toBe(resend);
  });
});

describe("游标推进", () => {
  it("非空新游标覆盖旧值", () => {
    expect(advanceCursor("old", "new")).toBe("new");
  });

  it("空游标保持旧值（覆盖成空会导致历史重放）", () => {
    expect(advanceCursor("old", "")).toBe("old");
    expect(advanceCursor("old", "   ")).toBe("old");
    expect(advanceCursor("old", undefined)).toBe("old");
  });
});

describe("入站文本提取", () => {
  it("文本、语音转写与媒体占位符都能提取", () => {
    const items: ILinkMessageItem[] = [
      { type: 1, text_item: { text: "帮我看看这个" } },
      { type: 2 },
      { type: 4, file_item: { file_name: "a.pdf" } },
    ];
    expect(extractInboundText(items)).toBe("帮我看看这个\n[图片]\n[文件] a.pdf");
  });

  it("有语音转写时用转写文本而不是占位符", () => {
    expect(extractInboundText([{ type: 3, voice_item: { text: "早上好" } }])).toBe("早上好");
  });

  it("没有可读文本时返回空串", () => {
    expect(extractInboundText(undefined)).toBe("");
    expect(extractInboundText([{ type: 2 }])).toBe("[图片]");
  });
});

describe("引用消息", () => {
  it("内联正文拼成引用前缀", () => {
    const item: ILinkMessageItem = {
      type: 1,
      text_item: { text: "是的" },
      ref_msg: { title: "天气", message_item: { type: 1, text_item: { text: "明天天气" } } },
    };
    expect(quotedPrefix(item)).toBe("[引用: 天气 | 明天天气]");
  });

  it("只有 id 时降级标注而不是静默丢弃", () => {
    const item: ILinkMessageItem = {
      type: 1,
      text_item: { text: "这个呢" },
      ref_msg: { svr_id: "7400000000000000001" },
    };
    expect(quotedPrefix(item)).toBe("[引用: msg 7400000000000000001]");
  });

  it("引用媒体按媒体标注", () => {
    const item: ILinkMessageItem = {
      type: 1,
      ref_msg: { title: "照片", message_item: { type: 2 } },
    };
    expect(quotedPrefix(item)).toBe("[引用媒体: 照片]");
  });

  it("无引用时返回空串", () => {
    expect(quotedPrefix({ type: 1, text_item: { text: "hi" } })).toBe("");
  });
});

describe("只处理用户消息", () => {
  it("bot 自己的回显被过滤", () => {
    const base: ILinkInboundMessage = { message_type: 1, from_user_id: "u@im.wechat" };
    expect(isInboundUserMessage(base)).toBe(true);
    expect(isInboundUserMessage({ ...base, message_type: 2 })).toBe(false);
    expect(isInboundUserMessage({ message_type: 1, from_user_id: "" })).toBe(false);
  });
});

describe("Markdown 降级", () => {
  it("图片语法整段删除，标题去掉井号", () => {
    expect(toWechatText("## 标题\n![图](http://x/y.png)\n正文")).toBe("标题\n\n正文");
  });

  it("表格分隔行删除，内容行保留", () => {
    const input = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    expect(toWechatText(input)).toBe("| a | b |\n| 1 | 2 |");
  });

  it("代码围栏内的内容原样保留（含看似 markdown 的行）", () => {
    const input = "```ts\n# 这是注释\n![不是图片](x)\n```";
    expect(toWechatText(input)).toBe("```ts\n# 这是注释\n![不是图片](x)\n```");
  });
});

describe("文本切块", () => {
  it("短文本不切", () => {
    expect(splitForWechat("短消息", 2000)).toEqual(["短消息"]);
  });

  it("超长文本按段落边界切分且不丢内容", () => {
    const paragraph = "a".repeat(120);
    const input = [paragraph, paragraph, paragraph].join("\n\n");
    const chunks = splitForWechat(input, 200);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("").replace(/\s/g, "").length).toBe(input.replace(/\s/g, "").length);
  });

  it("空文本返回空数组", () => {
    expect(splitForWechat("", 100)).toEqual([]);
  });
});

describe("扫码状态机", () => {
  const ctx = { baseUrl: "https://ilinkai.weixin.qq.com", refreshCount: 0, pendingVerifyCode: "" };

  it("wait 继续轮询", () => {
    expect(nextQrStep({ status: "wait" }, ctx)).toEqual({ action: "continue" });
  });

  it("need_verifycode 立即重试（不 sleep，否则 PIN 输入晚一拍）", () => {
    expect(nextQrStep({ status: "need_verifycode" }, ctx).action).toBe("retry-immediately");
    expect(nextQrStep({ status: "confirmed_but_need_verifycode" }, ctx).action).toBe("retry-immediately");
  });

  it("scaned_but_redirect 切换轮询基址", () => {
    const step = nextQrStep({ status: "scaned_but_redirect", redirect_host: "other.example.com" }, ctx);
    expect(step).toEqual({ action: "redirect", baseUrl: "https://other.example.com" });
  });

  it("无 redirect_host 时留在原 host", () => {
    expect(nextQrStep({ status: "scaned_but_redirect" }, ctx)).toEqual({ action: "continue" });
  });

  it("expired 换码，超过 3 次判失败", () => {
    expect(nextQrStep({ status: "expired" }, ctx).action).toBe("refresh");
    expect(nextQrStep({ status: "expired" }, { ...ctx, refreshCount: 3 }).action).toBe("fail");
  });

  it("binded_redirect 视为已连接成功（不是失败）", () => {
    const step = nextQrStep(
      { status: "binded_redirect", ilink_bot_id: "b@im.bot", bot_token: "t" },
      ctx,
    );
    expect(step.action).toBe("succeed");
  });

  it("confirmed 缺 ilink_bot_id 判失败", () => {
    expect(nextQrStep({ status: "confirmed", bot_token: "t" }, ctx).action).toBe("fail");
  });

  it("isLoginSuccess 与状态机口径一致", () => {
    expect(isLoginSuccess({ status: "confirmed" })).toBe(true);
    expect(isLoginSuccess({ status: "binded_redirect" })).toBe(true);
    expect(isLoginSuccess({ status: "expired" })).toBe(false);
  });

  it("confirmed 提取凭证并以返回 baseurl 为准", () => {
    const credentials = credentialsFromStatus({
      status: "confirmed",
      ilink_bot_id: "abc@im.bot",
      bot_token: "tok",
      ilink_user_id: "u@im.wechat",
      baseurl: "https://custom.example.com",
    });
    expect(credentials).toMatchObject({
      accountId: "abc@im.bot",
      token: "tok",
      baseUrl: "https://custom.example.com",
      userId: "u@im.wechat",
    });
  });

  it("PIN 规整化：只保留数字且长度合规", () => {
    expect(normalizeVerifyCode(" 12 34 ")).toBe("1234");
    expect(normalizeVerifyCode(5678)).toBe("5678");
    expect(normalizeVerifyCode("abc")).toBe("");
    expect(normalizeVerifyCode("1234567890")).toBe("");
  });
});
