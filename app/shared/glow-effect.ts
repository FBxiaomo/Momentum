export type GlowEffect = "subtle" | "off";

/** All previous animated presets opt in to the same brand accent. Preserve explicit opt-outs. */
export function readGlowEffect(raw: unknown): GlowEffect {
  return raw === "off" ? "off" : "subtle";
}
