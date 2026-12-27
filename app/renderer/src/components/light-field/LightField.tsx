import { useEffect, useRef } from 'react';
import type { Scene } from './engine.js';
import FieldWorker from './field.worker?worker&inline';
import { fieldForSession } from './rotation';

export function LightField({ size, session, active }: { size: number; session: string; active: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const art = canvas.current!;
    const logo = slot.current!;
    const stage = logo.parentElement!;
    if (!active) return;
    const preset = fieldForSession(session);
    const root = document.documentElement;
    // Project the actual edge pixels into the shell. A tiny, smoothly upscaled
    // texture diffuses the light without a second shader or a full-window blur.
    const shell = preset.id === 'marble' ? stage.closest<HTMLElement>('.shell-v3') : null;
    const spill = shell ? document.createElement('canvas') : null;
    const light = spill?.getContext('2d');
    if (spill && light) {
      spill.className = 'field-spill';
      spill.setAttribute('aria-hidden', 'true');
      spill.width = 64;
      spill.height = 40;
    }
    let edgeX = 0, edgeY = 0, fieldHeight = 0, lastSpill = -Infinity;
    const worker = new FieldWorker();
    const ctx = art.getContext('2d', { alpha: false })!;
    let scene: Scene | undefined;
    let busy = false, dirty = false, visible = true, moving = false;
    let timer = 0, last = 0, phase = 0, interval = 1000 / 30;
    let darkInk: boolean | undefined;
    const running = () => visible && !document.hidden && moving;
    function draw() {
      if (!scene || busy || !visible || document.hidden) return;
      const now = performance.now();
      if (last && running()) phase = (phase + Math.min(250, now - last) / (preset.period * 1000)) % 1;
      last = now;
      const rect = stage.getBoundingClientRect();
      const text = stage.querySelector('.chat-empty-greeting')?.getBoundingClientRect() ?? rect;
      busy = true;
      dirty = false;
      worker.postMessage({ scene, phase, bounds: [(text.left-rect.left)/rect.width,
        (text.top-rect.top)/rect.height, text.width/rect.width, text.height/rect.height] });
    }
    function configure() {
      clearTimeout(timer);
      last = 0;
      moving = root.dataset.perfTier !== 'lite';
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
      if (shell && spill && light && scene.theme === 'light' && edgeX > 0 && performance.now() - lastSpill >= 125) {
        lastSpill = performance.now();
        // Overlap the hidden area by a few texels so interpolation at the
        // rounded corner never samples a transparent pixel.
        light.clearRect(0, 0, spill.width, spill.height);
        light.drawImage(art, 0, 0, art.width * .12, art.height, 0, edgeY, edgeX + 3, fieldHeight);
        light.drawImage(art, 0, 0, art.width, art.height * .08, edgeX, 0, spill.width - edgeX, edgeY + 3);
        light.drawImage(art, 0, 0, art.width * .06, art.height * .06, 0, 0, edgeX, edgeY);
        if (!spill.isConnected) shell.append(spill);
      }
      darkInk = luminance > (darkInk === undefined ? .178 : darkInk ? .162 : .194);
      stage.style.setProperty('--field-ink', darkInk ? '#141418' : '#faf7fb');
      stage.style.setProperty('--field-shadow', luminance > .32 || luminance < .08 ? 'transparent' : darkInk ? '#ffffff36' : '#00000055');
      art.dataset.renderer = image instanceof ImageData ? 'cpu' : 'webgl';
      art.dataset.theme = scene.theme;
      art.dataset.field = scene.id;
      art.dataset.phase = phase.toFixed(6);
      const cadence = root.dataset.perfTier === 'balanced' ? Math.max(interval, 1000 / 20) : interval;
      if (running()) timer = window.setTimeout(draw, Math.max(0, cadence - (performance.now()-last)));
    };
    const resize = new ResizeObserver(configure);
    resize.observe(stage);
    resize.observe(logo);
    const observer = new MutationObserver(configure);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme','data-perf-tier'] });
    const viewport = new IntersectionObserver(([entry]) => { visible = !!entry?.isIntersecting; configure(); });
    viewport.observe(stage);
    document.addEventListener('visibilitychange', configure);
    configure();
    return () => {
      clearTimeout(timer);
      spill?.remove();
      worker.terminate();
      resize.disconnect(); observer.disconnect(); viewport.disconnect();
      document.removeEventListener('visibilitychange', configure);
      stage.style.removeProperty('--field-ink');
      stage.style.removeProperty('--field-shadow');
    };
  }, [session, active]);

  return <>
    <canvas className="inspiration-field" ref={canvas} aria-hidden="true" />
    <div ref={slot} className="field-logo" aria-hidden="true" style={{ width:size, height:size }} />
  </>;
}
