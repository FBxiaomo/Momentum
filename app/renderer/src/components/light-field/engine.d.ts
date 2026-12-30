export interface Scene {
  id: string;
  theme: 'dark' | 'light';
  width: number;
  height: number;
  cx: number;
  plane: number;
  bodyHeight: number;
  pure: false;
}
export const fields: {
  presets: { id: string; period: number }[];
  paint(canvas: HTMLCanvasElement, id: string, theme: Scene['theme'], options: { sizeLimit: number }): void;
  sample(id: string, x: number, y: number, aspect: number, theme: Scene['theme'], phase: number): number[];
};
export function createMotionStage(canvas: OffscreenCanvas): {
  configure(scene: Scene): void;
  paint(phase: number): boolean;
  destroy(): void;
};
export function createCPUComposer(): (scene: Scene & { phase: number }) => Uint8ClampedArray<ArrayBuffer>;
