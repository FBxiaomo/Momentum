// The event bus, remote clients and recovery buffer always keep canonical snapshots.
// This codec is used only between the desktop main process and one preload.
type Block = { type: string; text?: string; phase?: string };
export interface DesktopFrame {
  sessionId: string; chatId?: string; timestamp?: number; type: string;
  blocks?: Block[]; partial?: boolean;
  appendFrom?: number; baseFrame?: number; frame?: number;
}
type Snapshot = { text: string; serial: number; count: number; chat?: string; stamp?: number; kind: string };

export function desktopCodec() {
  const bases = new Map<string, Snapshot>();
  let serial = 0;
  function remember(e: DesktopFrame, text: string, frame: number, count: number) {
    bases.delete(e.sessionId);
    // Bound stationary streams even when a renderer disappears mid-turn.
    if (text.length > 256 * 1024) return;
    if (bases.size >= 12) bases.delete(bases.keys().next().value!);
    bases.set(e.sessionId, { text, serial: frame, count, chat: e.chatId, stamp: e.timestamp, kind: e.blocks![0]!.type });
  }
  return {
    clear() { bases.clear(); },
    encode(e: DesktopFrame): DesktopFrame {
      const block = e.blocks?.[0];
      const text = block?.text;
      if (e.type !== "message" || !e.partial || !text || e.blocks?.length !== 1 ||
          (block.type !== "text" && block.type !== "thinking")) {
        bases.delete(e.sessionId);
        return e;
      }
      const base = bases.get(e.sessionId);
      const frame = ++serial;
      if (base && base.count < 24 && base.chat === e.chatId && base.stamp === e.timestamp &&
          base.kind === block.type && text.startsWith(base.text)) {
        remember(e, text, frame, base.count + 1);
        return { ...e, frame, baseFrame: base.serial, appendFrom: base.text.length,
          blocks: [{ ...block, text: text.slice(base.text.length) }] };
      }
      remember(e, text, frame, 0);
      return { ...e, frame };
    },
    decode(e: DesktopFrame): DesktopFrame | undefined {
      const { frame, baseFrame, appendFrom, ...snapshot } = e;
      if (frame === undefined) {
        bases.delete(e.sessionId);
        return e;
      }
      const block = e.blocks?.[0];
      if (!block || typeof block.text !== "string") return;
      let text = block.text;
      if (baseFrame !== undefined) {
        const base = bases.get(e.sessionId);
        if (!base || base.serial !== baseFrame || base.text.length !== appendFrom) return;
        text = base.text + text;
        snapshot.blocks = [{ ...block, text }];
      }
      remember(snapshot, text, frame, 0);
      return snapshot;
    },
  };
}
