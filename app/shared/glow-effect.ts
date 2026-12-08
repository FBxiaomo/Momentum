export const activeGlowEffects = ["orbit", "slide", "breathe", "dual-orbit", "aurora", "pulse-wave", "corners"] as const;
export type GlowPreset = typeof activeGlowEffects[number];
export type GlowEffect = GlowPreset | "off";
export function readGlowEffect(raw: unknown): GlowEffect {
  return raw === "off" || activeGlowEffects.includes(raw as GlowPreset) ? raw as GlowEffect : "orbit";
}
