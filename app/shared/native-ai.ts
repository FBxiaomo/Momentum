export interface ModelReference { provider: string; model: string }
export interface NativeAiSettings {
  imageModel?: ModelReference;
}

export function parseNativeAiSettings(value: unknown): NativeAiSettings {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid native AI settings");
  const v = value as { imageModel?: Partial<ModelReference> | null };
  if (!v.imageModel) return {};
  const { provider, model } = v.imageModel;
  if (typeof provider !== "string" || !provider.trim() || typeof model !== "string" || !model.trim()) {
    throw new Error("Select a provider and model");
  }
  return { imageModel: { provider, model } };
}
