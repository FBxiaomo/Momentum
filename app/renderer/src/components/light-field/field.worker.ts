import { createCPUComposer, createMotionStage, fields, type Scene } from './engine.js';

// The UI requests one frame at a time. Geometry and fallback rasterization stay off the UI thread.
const surface = new OffscreenCanvas(2, 2);
let gpu: ReturnType<typeof createMotionStage> | undefined;
try { gpu = createMotionStage(surface); } catch { /* Software rendering below. */ }
const compose = createCPUComposer();
let lastKey = '';

function frame(scene: Scene, phase: number) {
  if (gpu) {
    try {
      const key = JSON.stringify(scene);
      if (key !== lastKey) {
        gpu.configure(scene);
        lastKey = key;
      }
      if (gpu.paint(phase)) return surface.transferToImageBitmap();
    } catch { /* A lost context can still use the software compositor. */ }
    gpu.destroy();
    gpu = undefined;
  }
  const scale = Math.min(1, 340 / Math.max(scene.width, scene.height));
  const width = Math.max(4, Math.round(scene.width * scale));
  const height = Math.max(4, Math.round(scene.height * scale));
  const pixels = compose({ ...scene, phase, width, height, cx: scene.cx * scale,
    plane: scene.plane * scale, bodyHeight: scene.bodyHeight * scale });
  return new ImageData(pixels, width, height);
}

self.onmessage = ({ data: { scene, phase, bounds } }: MessageEvent<{
  scene: Scene; phase: number; bounds: number[];
}>) => {
  const image = frame(scene, phase);
  const linear = (v = 0) => v <= 10.314 ? v / 3294.6 : ((v / 255 + .055) / 1.055) ** 2.4;
  let sum = 0;
  const [left = 0, top = 0, width = 0, height = 0] = bounds;
  for (let i = 1; i <= 9; i++) for (let j = 1; j <= 3; j++) {
    const [r,g,b] = fields.sample(scene.id, left + width*i/10, top + height*j/4,
      scene.width / scene.height, scene.theme, phase);
    sum += .2126*linear(r) + .7152*linear(g) + .0722*linear(b);
  }
  self.postMessage({ image, luminance: sum / 27 }, { transfer: [image instanceof ImageData ? image.data.buffer : image] });
};
