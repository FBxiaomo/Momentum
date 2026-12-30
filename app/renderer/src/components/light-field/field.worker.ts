import { createCPUComposer, createMotionStage, type Scene } from './engine.js';
import { greetingLuminance, type TextBounds } from './ink';

// The UI requests one frame at a time. Geometry and fallback rasterization stay off the UI thread.
const surface = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(2, 2) : undefined;
let gpu: ReturnType<typeof createMotionStage> | undefined;
try { if (surface) gpu = createMotionStage(surface); } catch { /* Software rendering below. */ }
const compose = createCPUComposer();
let lastKey = '';

function frame(scene: Scene, phase: number) {
  if (gpu && surface) {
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
  scene: Scene; phase: number; bounds: TextBounds;
}>) => {
  const image = frame(scene, phase);
  const luminance = greetingLuminance(scene, phase, bounds);
  self.postMessage({ image, luminance }, { transfer: [image instanceof ImageData ? image.data.buffer : image] });
};
