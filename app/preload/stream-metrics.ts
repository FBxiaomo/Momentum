/** Sample the encoded desktop packet. Avoid copying payloads or walking large arrays. */
function estimatePacket(packet: object): number {
  let bytes = 0;
  let remaining = 96;
  function count(value: unknown, depth: number) {
    if (--remaining < 0) return;
    if (typeof value === "string") { bytes += value.length * 2 + 2; return; }
    if (typeof value !== "object" || value === null || depth === 0) { bytes += 8; return; }
    for (const key in value) {
      if (remaining <= 0) break;
      bytes += key.length + 4;
      count((value as Record<string, unknown>)[key], depth - 1);
    }
  }
  count(packet, 6);
  return bytes;
}

interface Ids { sessionId?: string; turnId?: string; requestId?: string }

export function createStreamMetrics() {
  let events = 0, samples = 0, bytes = 0;
  let ids: Ids | undefined, mixed = false;
  let from = performance.now();
  return {
    record(packet: object) {
      if (events++ % 16 === 0) {
        samples++;
        bytes += estimatePacket(packet);
      }
      const current = (packet as { metricIds?: Ids }).metricIds;
      if (current) {
        if (ids && (ids.turnId !== current.turnId || ids.sessionId !== current.sessionId)) mixed = true;
        if (!mixed && ids && ids.requestId !== current.requestId) ids = { ...current, requestId: undefined };
        else ids ??= current;
      }
    },
    take() {
      const now = performance.now();
      const seconds = Math.max(0.001, (now - from) / 1000);
      const result = { ...(mixed ? {} : ids), streamEventsPerSecond: events / seconds,
        ipcBytesPerSecond: samples ? bytes / samples * events / seconds : 0 };
      from = now;
      events = samples = bytes = 0;
      ids = undefined;
      mixed = false;
      return result;
    },
  };
}
