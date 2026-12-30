import { describe, expect, it } from 'vitest';
import { fields, createCPUComposer } from './engine.js';
import { greetingLuminance } from './ink';
import { fieldForSession } from './rotation';

describe('Momentum inspiration fields', () => {
  it('keeps the same art for a session and shuffles without repeating across rounds', () => {
    const picks = Array.from({length: 48}, (_, i) => fieldForSession(String(i)).id);
    for (let n = 0; n < picks.length; n += 16) expect(new Set(picks.slice(n, n+16)).size).toBe(16);
    expect(picks[15]).not.toBe(picks[16]);
    expect(picks[31]).not.toBe(picks[32]);
    expect(fieldForSession('5').id).toBe(picks[5]);
  });
  it('renders all sixteen animated fields and the glass mark in both themes without WebGL', () => {
    const compose = createCPUComposer();
    for (const {id} of fields.presets) for (const theme of ['dark','light'] as const) {
      const scene = { id, theme, width:96, height:64, cx:48, plane:32, bodyHeight:19, pure:false as const };
      const image = compose({...scene, phase:0});
      const composeAtQuarter = compose({...scene, phase:.25});
      expect(image.length).toBe(96*64*4);
      expect(image.some((v,i) => v !== composeAtQuarter[i])).toBe(true);
    }
  });
  it('samples the home description separately when a light band crosses only the title', () => {
    const scene = { id: 'dawn', theme: 'dark' as const, width: 1000, height: 800 };
    const title = [.39, .38, .22, .0375];
    const home = greetingLuminance(scene, 0, { title, description: [.32, .455, .36, .0275] });
    expect(home.title).toBeGreaterThan(.178);
    expect(home.description).toBeLessThan(.178);
    const project = greetingLuminance(scene, 0, { title });
    expect(project.title).toBe(home.title);
    expect(project.description).toBeUndefined();
  });
});
