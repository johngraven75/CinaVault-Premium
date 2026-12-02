export type AiProviderStatus = {
  provider: "local" | "huggingface";
  model: string;
  requiresToken: boolean;
  enabled: boolean;
};

export const DEFAULT_LOCAL_AI_MODEL = "huihui_ai/qwen3-vl-abliterated:8b-thinking";

export function hasValidHuggingFaceToken(token?: string | null): boolean {
  return Boolean(
    token && token.trim().startsWith("hf_") && token.trim().length > 20,
  );
}

export function getSafeAiProvider(token?: string | null): AiProviderStatus {
  if (hasValidHuggingFaceToken(token)) {
    return {
      provider: "huggingface",
      model: "huihui-ai/Qwen2.5-7B-Instruct-abliterated-v2",
      requiresToken: true,
      enabled: true,
    };
  }

  return {
    provider: "local",
    model: DEFAULT_LOCAL_AI_MODEL,
    requiresToken: false,
    enabled: true,
  };
}

export function shouldSuppressUnauthorizedModelError(
  statusCode: number,
): boolean {
  return statusCode === 401 || statusCode === 403;
}
