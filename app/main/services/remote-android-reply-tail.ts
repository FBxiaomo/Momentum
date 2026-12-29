// Android uses only the last reply boundary when recovering an in-flight reply.
// Never send retired partial frames or tool/shell payloads that this view cannot render.
export function androidReplyTail(events: unknown[]) {
  for (let i = events.length - 1; i >= 0; i--) {
    const frame = events[i] as {type?: string; partial?: boolean; eventSequence?: number; blocks?: unknown[]} | null;
    if (!frame || !["turn_start", "turn_end", "error", "message_start", "message"].includes(frame.type ?? "")) continue;
    if (frame.type !== "message" || !frame.partial) return [];
    return [{ type: "message", partial: true, eventSequence: frame.eventSequence,
      blocks: (Array.isArray(frame.blocks) ? frame.blocks : []).flatMap((b) => {
        const t = b as {type?: string; text?: unknown} | null;
        return t?.type === "text" && typeof t.text === "string" ? [{type: "text", text: t.text}] : [];
      }) }];
  }
  return [];
}
