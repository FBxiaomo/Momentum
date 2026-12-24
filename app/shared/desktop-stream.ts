// Only the desktop IPC wire uses deltas. Recovery, remote clients and chat
// consumers continue to see complete canonical snapshots.
type Block = { type: string; text?: string; phase?: string };
export interface DesktopFrame {
  sessionId: string; chatId?: string; timestamp?: number; type: string;
  blocks?: Block[]; partial?: boolean;
  appendFrom?: number; baseFrame?: number; frame?: number;
}
type TextBlock = Block & { text: string };
type TextRun = { type: string; text: string };
type Snapshot = { runs: TextRun[]; serial: number; count: number; chat?: string; stamp?: number };
const MAX_CHARS = 256 * 1024, MAX_BLOCKS = 64, MAX_BASES = 12, MAX_DELTAS = 24;

function textBlocks(e: DesktopFrame): e is Omit<DesktopFrame, "blocks"> & { blocks: TextBlock[] } {
  return e.type === "message" && !!e.partial && !!e.blocks?.length && e.blocks.length <= MAX_BLOCKS
    && e.blocks.every(b => (b.type === "text" || b.type === "thinking") && typeof b.text === "string");
}

export function desktopCodec() {
  const bases = new Map<string, Snapshot>();
  let serial = 0;
  function remember(e: DesktopFrame, blocks: TextBlock[], frame: number, count: number) {
    bases.delete(e.sessionId);
    // Keep primitive snapshots only (never a caller's mutable block array or tool args).
    if (blocks.reduce((n, b) => n + b.text.length, 0) > MAX_CHARS) return;
    if (bases.size >= MAX_BASES) bases.delete(bases.keys().next().value!);
    bases.set(e.sessionId, { runs: blocks.map(({ type, text }) => ({ type, text })),
      serial: frame, count, chat: e.chatId, stamp: e.timestamp });
  }
  return {
    clear() { bases.clear(); },
    encode(e: DesktopFrame): DesktopFrame {
      if (!textBlocks(e)) {
        bases.delete(e.sessionId);
        return e;
      }
      const base = bases.get(e.sessionId);
      const frame = ++serial;
      const last = e.blocks.length - 1;
      // Earlier text/analysis blocks are usually settled. Preserve all metadata on
      // every frame, but do not transmit those strings again to each desktop window.
      if (base && base.count < MAX_DELTAS && base.chat === e.chatId && base.stamp === e.timestamp &&
          base.runs.length === e.blocks.length && e.blocks.every((b, i) =>
            b.type === base.runs[i]!.type && (i === last ? b.text.startsWith(base.runs[i]!.text) : b.text === base.runs[i]!.text))) {
        const appendFrom = base.runs[last]!.text.length;
        remember(e, e.blocks, frame, base.count + 1);
        return { ...e, frame, baseFrame: base.serial, appendFrom,
          blocks: e.blocks.map((b, i) => ({ ...b, text: i === last ? b.text.slice(appendFrom) : "" })) };
      }
      remember(e, e.blocks, frame, 0);
      return { ...e, frame };
    },
    decode(e: DesktopFrame): DesktopFrame | undefined {
      const { frame, baseFrame, appendFrom, ...snapshot } = e;
      if (frame === undefined) {
        bases.delete(e.sessionId);
        return e;
      }
      if (!textBlocks(e)) return;
      let blocks = e.blocks;
      if (baseFrame !== undefined) {
        const base = bases.get(e.sessionId);
        const last = blocks.length - 1;
        if (!base || base.serial !== baseFrame || base.chat !== e.chatId || base.stamp !== e.timestamp ||
            base.runs.length !== blocks.length || base.runs[last]!.text.length !== appendFrom ||
            !blocks.every((b, i) => b.type === base.runs[i]!.type && (i === last || !b.text))) return;
        blocks = blocks.map((b, i) => ({ ...b, text: base.runs[i]!.text + b.text }));
        snapshot.blocks = blocks;
      }
      remember(snapshot, blocks, frame, 0);
      return snapshot;
    },
  };
}
