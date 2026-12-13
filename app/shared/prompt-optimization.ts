export interface PromptOptimizationRequest {
  requestId: string;
  prompt: string;
  model?: string;
  provider?: string;
  thinkingLevel: string;
}
