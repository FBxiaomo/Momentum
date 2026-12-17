interface MetricsPort {
  takeStream(): { streamEventsPerSecond: number };
  reportRenderer(summary: Record<string, unknown>): void;
}
let listeners = 0;
let interval: ReturnType<typeof setInterval> | undefined;
let observer: PerformanceObserver | undefined;
let paintFrame = 0;
let paintSampled = false;
let commitSample: { sessionId: string; received: number } | undefined;
let markdownParseMs = 0, reactCommitMs: number | null = null, paintLagMs: number | null = null, longTaskCount = 0;

function reset() {
  markdownParseMs = longTaskCount = 0;
  reactCommitMs = paintLagMs = null;
  paintSampled = false;
  commitSample = undefined;
  if (paintFrame) cancelAnimationFrame(paintFrame);
  paintFrame = 0;
}

export function monitorChatRendering(port?: MetricsPort) {
  if (!port) return;
  if (++listeners === 1) {
    try { port.takeStream(); } catch { /* A failed sample cannot prevent cleanup. */ }
    if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
      try {
        observer = new PerformanceObserver(entries => { longTaskCount += entries.getEntries().length; });
        observer.observe({ type: "longtask" });
      } catch { observer = undefined; }
    }
    interval = setInterval(() => {
      try {
        const stream = port.takeStream();
        if (stream.streamEventsPerSecond || markdownParseMs || reactCommitMs !== null || longTaskCount) {
          port.reportRenderer({ markdownParseMs, reactCommitMs, paintLagMs,
            longTaskCount: observer ? longTaskCount : null });
        }
      } catch { /* A closed renderer may lose its metrics bridge. */ }
      finally { reset(); }
    }, 1000);
  }
  return () => {
    if (--listeners !== 0) return;
    clearInterval(interval);
    observer?.disconnect();
    observer = undefined;
    reset();
  };
}

export function sampleChatPaint(sessionId: string): void {
  if (!listeners || paintSampled || paintFrame || document.hidden) return;
  paintSampled = true;
  commitSample = { sessionId, received: performance.now() };
}

export function measureChatMarkdown<T>(parse: () => T): T {
  if (!listeners) return parse();
  const began = performance.now();
  try { return parse(); } finally { markdownParseMs += performance.now() - began; }
}

/** Measures arrival to a React layout effect after the message DOM has committed. */
export function recordChatCommit(sessionId: string): void {
  if (commitSample?.sessionId !== sessionId) return;
  const { received } = commitSample;
  commitSample = undefined;
  reactCommitMs = Math.max(0, performance.now() - received);
  // Sample a paint opportunity after React has committed the message DOM.
  paintFrame = requestAnimationFrame(() => {
    paintFrame = requestAnimationFrame(now => {
      paintFrame = 0;
      paintLagMs = Math.max(0, now - received);
    });
  });
}
