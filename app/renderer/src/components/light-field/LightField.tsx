import { useEffect, useLayoutEffect, useRef } from 'react';
import { fields, type Scene } from './engine.js';
import FieldWorker from './field.worker?worker&inline';
import { greetingLuminance, type TextBounds } from './ink';
import { fieldForSession } from './rotation';

function greetingBounds(stage: HTMLElement): TextBounds {
  const rect = stage.getBoundingClientRect();
  if (!rect.width || !rect.height) return { title: [.4, .4, .2, .05] };
  const relative = (text: DOMRect) => [(text.left - rect.left) / rect.width, (text.top - rect.top) / rect.height,
    text.width / rect.width, text.height / rect.height];
  const title = stage.querySelector('.chat-empty-greeting')?.getBoundingClientRect() ?? rect;
  const description = stage.querySelector('.creation-welcome p')?.getBoundingClientRect();
  return { title: relative(title), description: description && relative(description) };
}

type Ink = { title: boolean; description?: boolean };
function applyInk(stage: HTMLElement, light: ReturnType<typeof greetingLuminance>, previous?: Ink): Ink {
  function paint(prefix: string, luminance: number, wasDark?: boolean) {
    // Hysteresis keeps moving highlights from continuously flipping the text color.
    const dark = luminance > (wasDark === undefined ? .178 : wasDark ? .162 : .194);
    stage.style.setProperty(prefix + '-ink', dark ? (luminance > .46 ? '#454653' : '#141418') : '#faf7fb');
    stage.style.setProperty(prefix + '-shadow', luminance > .46 || luminance < .05 ? 'transparent' : dark ? '#ffffff55' : '#00000075');
    return dark;
  }
  return {
    title: paint('--field', light.title, previous?.title),
    description: light.description === undefined ? undefined : paint('--field-description', light.description, previous?.description),
  };
}

export function LightField({ size, session, active }: { size: number; session: string; active: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const select = useRef<((key: string) => void) | null>(null);

  // The first shader compile can take longer than the page transition. Paint
  // the same field at thumbnail size before first paint, even without Workers.
  useLayoutEffect(() => {
    const art = canvas.current!;
    if (!active || art.dataset.field || !art.getContext('2d', { alpha: false })) return;
    const { id } = fieldForSession(session);
    const root = document.documentElement;
    const stage = art.parentElement!;
    const preview = () => {
      const theme = root.dataset.theme === 'dark' ? 'dark' : 'light';
      const bounds = greetingBounds(stage);
      fields.paint(art, id, theme, { sizeLimit: 32 });
      applyInk(stage, greetingLuminance({ id, theme, width: art.width, height: art.height }, 0, bounds));
      art.dataset.preview = id;
    };
    preview();
    const observer = new MutationObserver(() => {
      if (art.dataset.field) observer.disconnect();
      else preview();
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    observer.observe(art, { attributes: true, attributeFilter: ['data-field'] });
    return () => observer.disconnect();
  }, [active, session]);

  useEffect(() => {
    const art = canvas.current!;
    const logo = slot.current!;
    const stage = logo.parentElement!;
    if (!active || typeof Worker === 'undefined') return;
    const ctx = art.getContext('2d', { alpha: false });
    if (!ctx) return;
    let preset: ReturnType<typeof fieldForSession> | undefined;
    const root = document.documentElement;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    // Project the actual edge pixels into the shell. A tiny, smoothly upscaled
    // texture diffuses the light without a second shader or a full-window blur.
    const shell = stage.closest<HTMLElement>('.shell-v3');
    const spill = shell ? document.createElement('canvas') : null;
    const light = spill?.getContext('2d');
    if (spill && light) {
      spill.className = 'field-spill';
      spill.setAttribute('aria-hidden', 'true');
      spill.width = 64;
      spill.height = 40;
    }
    let edgeX = 0, edgeY = 0, fieldHeight = 0, lastSpill = -Infinity;
    let worker: Worker;
    try {
      worker = new FieldWorker();
    } catch (error) {
      console.warn('[light-field] Could not start renderer', error);
      return;
    }
    let scene: Scene | undefined;
    let busy = false, dirty = false, visible = true, moving = false;
    let timer = 0, last = 0, phase = 0, interval = 1000 / 30;
    let darkInk: Ink | undefined;
    const running = () => visible && !document.hidden && moving;
    function draw() {
      if (!preset || !scene || busy || !visible || document.hidden) return;
      const now = performance.now();
      if (last && running()) phase = (phase + Math.min(250, now - last) / (preset.period * 1000)) % 1;
      last = now;
      busy = true;
      dirty = false;
      worker.postMessage({ scene, phase, bounds: greetingBounds(stage) });
    }
    function configure() {
      if (!preset) return;
      clearTimeout(timer);
      last = 0;
      // Repaint one still frame on preference, layout or theme changes.
      moving = !reduced.matches && root.dataset.perfTier !== 'lite';
      const r = stage.getBoundingClientRect(), b = logo.getBoundingClientRect();
      if (!r.width || !r.height) return;
      if (shell && spill) {
        const bounds = shell.getBoundingClientRect();
        edgeX = Math.round((r.left - bounds.left) * spill.width / bounds.width);
        edgeY = Math.round((r.top - bounds.top) * spill.height / bounds.height);
        fieldHeight = Math.round(r.height * spill.height / bounds.height);
        lastSpill = -Infinity;
      }
      const scale = Math.min(1, 760/Math.max(r.width,r.height), 560/Math.min(r.width,r.height));
      const width = Math.max(4, Math.round(r.width*scale)), height = Math.max(4, Math.round(r.height*scale));
      const asset = b.width * (innerHeight <= 540 ? 4.6 : 6.56);
      scene = { id: preset.id, theme: root.dataset.theme === 'dark' ? 'dark' : 'light', width, height,
        cx: (b.left-r.left+b.width/2)*width/r.width, plane: (b.top-r.top+b.height/2+asset*26.5/1774)*height/r.height,
        bodyHeight: asset*314/1774*height/r.height, pure: false };
      dirty = true;
      draw();
    }
    worker.onmessage = ({ data: { image, luminance } }) => {
      busy = false;
      if (!scene || dirty || document.hidden || !visible) {
        image.close?.();
        if (dirty) draw();
        return;
      }
      if (art.width !== image.width || art.height !== image.height) {
        art.width = image.width;
        art.height = image.height;
      }
      if (image instanceof ImageData) {
        interval = 1000 / 12;
        ctx.putImageData(image, 0, 0);
      } else {
        ctx.drawImage(image, 0, 0);
        image.close();
      }
      if (shell && spill && light && edgeX > 0 && performance.now() - lastSpill >= 125) {
        lastSpill = performance.now();
        // Overlap the hidden area by a few texels so interpolation at the
        // rounded corner never samples a transparent pixel.
        light.clearRect(0, 0, spill.width, spill.height);
        light.drawImage(art, 0, 0, art.width * .12, art.height, 0, edgeY, edgeX + 3, fieldHeight);
        light.drawImage(art, 0, 0, art.width, art.height * .08, edgeX, 0, spill.width - edgeX, edgeY + 3);
        light.drawImage(art, 0, 0, art.width * .06, art.height * .06, 0, 0, edgeX, edgeY);
        if (!spill.isConnected) shell.append(spill);
      }
      darkInk = applyInk(stage, luminance, darkInk);
      art.dataset.renderer = image instanceof ImageData ? 'cpu' : 'webgl';
      art.dataset.theme = scene.theme;
      art.dataset.field = scene.id;
      if (art.dataset.preview) delete art.dataset.preview;
      art.dataset.phase = phase.toFixed(6);
      const cadence = root.dataset.perfTier === 'balanced' ? Math.max(interval, 1000 / 20) : interval;
      if (running()) timer = window.setTimeout(draw, Math.max(0, cadence - (performance.now()-last)));
    };
    // A new, still-empty chat can reuse the same composer. Keep the worker and
    // the previous frame until the newly selected scene is ready to paint.
    select.current = key => {
      preset = fieldForSession(key);
      phase = 0;
      darkInk = undefined;
      configure();
    };
    const resize = new ResizeObserver(configure);
    resize.observe(stage);
    resize.observe(logo);
    const observer = new MutationObserver(configure);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme','data-perf-tier'] });
    const viewport = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; configure(); });
    viewport.observe(stage);
    document.addEventListener('visibilitychange', configure);
    reduced.addEventListener('change', configure);
    return () => {
      select.current = null;
      clearTimeout(timer);
      spill?.remove();
      worker.terminate();
      resize.disconnect(); observer.disconnect(); viewport.disconnect();
      document.removeEventListener('visibilitychange', configure);
      reduced.removeEventListener('change', configure);
      stage.style.removeProperty('--field-ink');
      stage.style.removeProperty('--field-shadow');
      stage.style.removeProperty('--field-description-ink');
      stage.style.removeProperty('--field-description-shadow');
    };
  }, [active]);

  useEffect(() => {
    if (active) select.current?.(session);
  }, [active, session]);

  return <>
    <canvas className="inspiration-field" ref={canvas} aria-hidden="true" />
    <div ref={slot} className="field-logo" aria-hidden="true" style={{ width:size, height:size }} />
  </>;
}
