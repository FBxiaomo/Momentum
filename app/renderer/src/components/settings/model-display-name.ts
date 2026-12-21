const spellings = new Map(Object.entries({
  deepseek: "DeepSeek", glm: "GLM", gpt: "GPT", flashx: "FlashX",
  openai: "OpenAI", minimax: "MiniMax", llama: "Llama", qwen: "Qwen",
  ai: "AI", vl: "VL", moe: "MoE", oss: "OSS", eco: "ECO",
}));

/** Only for suggested names. Keep request IDs and user-entered names intact. */
export function modelDisplayName(id: string, supplied?: string): string {
  const source = supplied?.trim() || id.trim();
  return source.split(/[-_\s/]+/).filter(Boolean).map(part =>
    spellings.get(part.toLowerCase()) ?? part.charAt(0).toUpperCase() + part.slice(1)
  ).join(" ") || source;
}
