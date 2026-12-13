import { expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { Api, Model } from "@earendil-works/pi-ai";
import { botDesign, botRequest } from "../../shared/mlin-bot";
import { generateBot } from "./mlin-bot";

const previous = botDesign.parse({
  name: "Pear", ink: "#372028", accent: "#ff7766", eyeY: 82, eyeGap: 24, eyeSize: 6, motion: "soft",
  shapes: [{ layer: "head", d: "M45 90 C45 4 155 4 155 90 Q100 150 45 90 Z", fill: "#fedb99", stroke: "#372028", width: 4 }],
});
const request = botRequest.parse({ requestId: crypto.randomUUID(), prompt: "change the color", previous });
const model = { id: "selected" } as Model<Api>;

it("sends only the request and previous layers and validates the revised drawing", async () => {
  const design = { ...previous, ink: "#502335" };
  const completeSimple = vi.fn(async () => fauxAssistantMessage([fauxText("\x60\x60\x60json\n" + JSON.stringify(design) + "\n\x60\x60\x60")]));
  const signal = new AbortController().signal;
  await expect(generateBot({ completeSimple }, model, request, signal)).resolves.toEqual(design);
  expect(completeSimple).toHaveBeenCalledWith(model, expect.objectContaining({
    messages: [expect.objectContaining({ role: "user", content: JSON.stringify({ description: request.prompt, previous }) })],
  }), { signal });
});

it("rejects invalid geometry, external paint, extra markup, oversized layers and truncated replies", async () => {
  for (const patch of [{ d: "M10 10 L10" }, { fill: "url(#paint)" }, { html: "<svg/>" }, { d: "M0 0 L500 500" }]) {
    expect(botDesign.safeParse({ ...previous, shapes: [{ ...previous.shapes[0], ...patch }] }).success).toBe(false);
  }
  expect(botDesign.safeParse({ ...previous, shapes: Array(49).fill(previous.shapes[0]) }).success).toBe(false);
  const completeSimple = vi.fn(async () => fauxAssistantMessage("{}", { stopReason: "length" }));
  await expect(generateBot({ completeSimple }, model, request, new AbortController().signal)).rejects.toThrow("BOT_MODEL_FAILED");
  await expect(generateBot({ completeSimple }, model, request, AbortSignal.abort())).rejects.toThrow();
  expect(completeSimple).toHaveBeenCalledOnce();
});
