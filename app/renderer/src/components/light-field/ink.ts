import { fields, type Scene } from './engine.js';

type Field = Pick<Scene, 'id' | 'theme' | 'width' | 'height'>;
export type TextBounds = { title: number[]; description?: number[] };

function sampleLight(scene: Field, phase: number, bounds: number[]) {
  const [left = 0, top = 0, width = 0, height = 0] = bounds;
  const linear = (v = 0) => v <= 10.314 ? v / 3294.6 : ((v / 255 + .055) / 1.055) ** 2.4;
  let sum = 0;
  for (let i = 1; i <= 9; i++) for (let j = 1; j <= 3; j++) {
    const [r, g, b] = fields.sample(scene.id, left + width * i / 10, top + height * j / 4,
      scene.width / scene.height, scene.theme, phase);
    sum += .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b);
  }
  return sum / 27;
}

/** A bright band behind the title can leave the description in deep shadow. */
export function greetingLuminance(scene: Field, phase: number, bounds: TextBounds) {
  return {
    title: sampleLight(scene, phase, bounds.title),
    description: bounds.description && sampleLight(scene, phase, bounds.description),
  };
}
