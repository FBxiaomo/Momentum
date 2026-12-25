/** One explicit request for a text proposal. This API cannot apply a merge. */
export interface MergeAiModel {
  provider: string;
  modelId: string;
  /** Opaque revision; never send credentials or provider configuration to the renderer. */
  route: string;
  endpoint?: string;
}

export interface MergeAiProposal {
  text: string;
  summary: string;
  risks: string[];
  provider: string;
  modelId: string;
}
