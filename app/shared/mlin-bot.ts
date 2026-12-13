import { z } from "zod";

const color = z.string().regex(/^#[\da-f]{6}$/i);
const paint = z.union([color, z.literal("none")]);
const pathData = z.string().trim().min(3).max(900).refine(value => {
  if (!/^M[\d.,\sMLQCZ-]+$/u.test(value)) return false;
  const tokens = value.match(/[MLQCZ]|-?\d+(?:\.\d+)?/g);
  if (!tokens || tokens.join("") !== value.replace(/[\s,]/g, "")) return false;
  const length: Record<string, number> = { M: 2, L: 2, Q: 4, C: 6, Z: 0 };
  let index = 0, drawn = false, command = "";
  while (index < tokens.length) {
    if (/^[MLQCZ]$/.test(tokens[index]!)) command = tokens[index++]!;
    else if (!command || command === "Z") return false;
    const count = length[command]!;
    for (let offset = 0; offset < count; offset++) {
      const point = Number(tokens[index++]);
      if (!Number.isFinite(point) || point < -50 || point > 250) return false;
    }
    if (command !== "Z" && command !== "M") drawn = true;
    if (command === "M") command = "L";
  }
  return drawn;
});
const shape = z.object({
  layer: z.enum(["back", "body", "head", "detail", "front"]),
  d: pathData, fill: paint, stroke: paint, width: z.number().min(0).max(10),
}).strict().refine(item => item.fill !== "none" || (item.stroke !== "none" && item.width > 0));
export const botDesign = z.object({
  name: z.string().trim().min(1).max(24),
  ink: color, accent: color,
  eyeY: z.number().min(55).max(99), eyeGap: z.number().min(12).max(38),
  eyeSize: z.number().min(3).max(10),
  motion: z.enum(["soft", "bouncy", "calm"]),
  shapes: z.array(shape).min(1).max(48),
}).strict().refine(value => value.shapes.some(item => item.layer === "head" && item.fill !== "none"));
export type BotDesign = z.infer<typeof botDesign>;
export const botRequest = z.object({
  requestId: z.uuid(), prompt: z.string().trim().min(1).max(1200),
  model: z.string().max(240).optional(), previous: botDesign.optional(),
}).strict();
export type BotRequest = z.infer<typeof botRequest>;
