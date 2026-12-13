import { useEffect, useRef, useState } from "react";
import type { AttachItem } from "./chat-utils";
import { isImagePath } from "@shared/image-files";

// Only drop bytes if the upload reader can retrieve the original for retry.
export function historyAttachment(file: AttachItem): AttachItem {
  if (file.kind !== "image" || !file.dataUrl || !isImagePath(file.path) ||
      !/[\\/]uploads[\\/]\d{13}-[^\\/]+$/u.test(file.path) ||
      file.dataUrl.length > 32 * 1024 * 1024 * 4 / 3) return file;
  return { ...file, dataUrl: undefined };
}

// Only virtual rows close to the viewport may enqueue work. Cache downscaled pixels,
// never the source data URL or a reference to a session's attachment list.
const thumbnails = new Map<string, { url: string; bytes: number }>();
const queue = new Set<() => Promise<void>>();
let running = 0, bytes = 0;
function pump() {
  while (running < 2 && queue.size) {
    const run = queue.values().next().value!;
    queue.delete(run);
    running++;
    void run().finally(() => { running--; pump(); });
  }
}
async function thumbnail(path: string) {
  const found = thumbnails.get(path);
  if (found) {
    thumbnails.delete(path);
    thumbnails.set(path, found);
    return found.url;
  }
  const src = await window.electronAPI.file.readUpload(path);
  if (!src) return;
  const image = new Image();
  image.src = src;
  await image.decode();
  const scale = Math.min(1, 520 / image.naturalWidth, 440 / image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  const url = canvas.toDataURL("image/webp", 0.86);
  const size = url.length * 2 + canvas.width * canvas.height * 4;
  bytes += size - (thumbnails.get(path)?.bytes ?? 0);
  thumbnails.set(path, { url, bytes: size });
  while (bytes > 12 * 1024 * 1024 || thumbnails.size > 64) {
    const oldest = thumbnails.keys().next().value!;
    bytes -= thumbnails.get(oldest)!.bytes;
    thumbnails.delete(oldest);
  }
  return url;
}

export function HistoryImage({ file, active, preview, open }: {
  file: AttachItem; active: boolean; preview: (file: AttachItem) => void;
  open?: (src: string, name: string, source?: HTMLElement) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const button = ref.current;
    if (!active || !button || !file.path) { setUrl(undefined); return; }
    let alive = true, requested = false;
    const run = async () => {
      try {
        const result = await thumbnail(file.path);
        if (alive) setUrl(result);
      } catch { /* keep the file button available */ }
    };
    const load = () => {
      if (requested || !alive) return;
      requested = true;
      observer?.disconnect();
      queue.add(run);
      pump();
    };
    const observer = typeof IntersectionObserver === "undefined" ? undefined :
      new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) load(); }, { rootMargin: "480px" });
    if (observer) observer.observe(button); else load();
    return () => { alive = false; observer?.disconnect(); queue.delete(run); };
  }, [active, file.path]);
  return <button ref={ref} type="button" title={file.name} className="md-transform-origin min-w-0 cursor-zoom-in overflow-hidden"
    onClick={async event => {
      const target = event.currentTarget;
      if (!open || !url) { preview(file); return; }
      const src = await window.electronAPI.file.readUpload(file.path).catch(() => null);
      if (!target.isConnected || target.closest('[aria-hidden="true"]')) return;
      if (src) open(src, file.name, target); else preview(file);
    }}>
    {url ? <img src={url} alt={file.name} className="max-w-[260px] max-h-[220px] object-contain" /> :
      <span className="block truncate max-w-[200px] px-2 py-1">{file.name}</span>}
  </button>;
}
