import { describe, expect, it } from "vitest";
import { createTimelineSelector, startsMessageIdentity } from "./chat-message-presentation";
import type { ChatMessage } from "./chat-utils";

const ai = (id: number, patch: Partial<ChatMessage> = {}): ChatMessage => ({
  id, role: "ai", timestamp: id, entries: [{ kind: "text", text: "reply", timestamp: id }], ...patch,
});
const user = (id: number, patch: Partial<ChatMessage> = {}): ChatMessage => ({ id, role: "user", timestamp: id, text: "question", ...patch });

const messageIdentityStarts = (messages: ChatMessage[]) => messages.map((_, index) => startsMessageIdentity(messages, index));

describe("streaming timeline subscription", () => {
  it("isolates text refreshes but propagates changes in identity, tools, history and terminal metadata", () => {
    const select = createTimelineSelector();
    const prompt = user(1);
    const prose = (value: string) => ai(2, {streaming:true, entries:[{kind:"text",text:value,timestamp:2}]});
    const first = [prompt,prose("first")];
    const next = [prompt,prose("first part")];
    expect(select(first)).toBe(first);
    expect(select(next)).toBe(first);
    expect(select(next)).toBe(first);
    expect(next[1]!.entries?.[0]).toMatchObject({text:"first part"});
    for(const update of [
      [user(1,{text:"edited"}),prose("second")],
      [prompt,ai(2,{streaming:true,entryId:"new-id"})],
      [prompt,ai(2,{streaming:true,entries:[{kind:"text",text:"second",phase:"commentary",timestamp:4}]})],
      [prompt,ai(2,{streaming:true,entries:[{kind:"tool_use",id:"a",name:"ask_user",input:{},timestamp:3,collapsed:true}]})],
      [prompt,ai(2,{streaming:true,turnOutcome:"cancelled"})],
      [prompt,ai(2,{streaming:true,stopReason:"stop"})],
      [prompt,ai(2,{streaming:false})],
      [prompt,prose("with another message"),user(3)],
    ]) {
      const fresh = createTimelineSelector();
      fresh(first);
      expect(fresh(update)).toBe(update);
    }
    expect(select(undefined)).toBeUndefined();
    expect(select(next)).toBe(next);
  });
});

describe("message identity presentation", () => {
  it("keeps the same heading for thinking, tools and prose, but respects role boundaries", () => {
    const messages = [user(1), ai(2, { entries: [{kind:"thinking",text:"preparing",timestamp:2}] }),
      ai(3, { entries: [{kind:"tool_use",name:"read",input:{},collapsed:false,timestamp:3}] }),
      ai(4), ai(5,{agentRole:"designer"}), ai(6,{agentRole:"designer"}), ai(7)];
    expect(messageIdentityStarts(messages)).toEqual([true,true,false,false,true,false,true]);
  });
  it("groups consecutive replies without merging or mutating their action targets", () => {
    const messages = [user(1), ai(2), ai(3), ai(4)];
    const before = structuredClone(messages);
    expect(messageIdentityStarts(messages)).toEqual([true, true, false, false]);
    expect(messages).toEqual(before);
  });
  it("starts a heading for automatic output after a settled plain reply", () => {
    expect(messageIdentityStarts([ai(1, { turnOutcome: "completed" }), ai(2)])).toEqual([true, true]);
  });
  it("starts a new heading after a question or a system notification", () => {
    expect(messageIdentityStarts([ai(1), user(2), ai(3), user(4, { customType: "system_message" }), ai(5)]))
      .toEqual([true, true, true, true, true]);
  });
  it("keeps agent, model and provider boundaries visible", () => {
    expect(messageIdentityStarts([ai(1), ai(2, { agentRole: "designer" }), ai(3, { agentRole: "designer" }), ai(4), ai(5, { model: "other" }), ai(6, { model: "other", provider: "other" })]))
      .toEqual([true, true, false, true, true, true]);
  });
  it("does not let an invisible streaming placeholder consume the first heading", () => {
    expect(messageIdentityStarts([ai(1, { entries: [] }), ai(2), ai(3, { entries: [] }), ai(4)]))
      .toEqual([true, true, true, false]);
  });
  it.each(["outOfContext", "imageStripped", "forwarded"] as const)("keeps %s identity and warning context visible", flag => {
    expect(messageIdentityStarts([ai(1), ai(2, { [flag]: true }), ai(3)]))
      .toEqual([true, true, true]);
  });
});
