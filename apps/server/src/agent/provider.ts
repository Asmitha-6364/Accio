import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";
import type { LlmProvider } from "../env.js";

export interface LlmConfig {
  readonly provider: LlmProvider;
  readonly model?: string | undefined;
  readonly googleApiKey?: string | undefined;
  readonly openaiApiKey?: string | undefined;
  readonly groqApiKey?: string | undefined;
  readonly openrouterApiKey?: string | undefined;
}

const DEFAULT_MODELS: Record<LlmProvider, string> = {
  google: "gemini-3.5-flash-lite",
  openai: "gpt-4o-mini",
  groq: "llama-3.3-70b-versatile",
  openrouter: "google/gemini-2.5-flash",
};

export function createLanguageModel(config: LlmConfig): {
  readonly model: LanguageModel;
  readonly provider: LlmProvider;
  readonly modelId: string;
} {
  const modelId = config.model ?? DEFAULT_MODELS[config.provider];

  switch (config.provider) {
    case "google": {
      if (!config.googleApiKey) {
        throw new Error(
          "GOOGLE_GENERATIVE_AI_API_KEY is required when LLM_PROVIDER=google",
        );
      }
      const google = createGoogleGenerativeAI({ apiKey: config.googleApiKey });
      return { model: google(modelId), provider: "google", modelId };
    }
    case "openai": {
      if (!config.openaiApiKey) {
        throw new Error("OPENAI_API_KEY is required when LLM_PROVIDER=openai");
      }
      const openai = createOpenAI({ apiKey: config.openaiApiKey });
      return { model: openai(modelId), provider: "openai", modelId };
    }
    case "groq": {
      if (!config.groqApiKey) {
        throw new Error("GROQ_API_KEY is required when LLM_PROVIDER=groq");
      }
      const groq = createOpenAI({
        apiKey: config.groqApiKey,
        baseURL: "https://api.groq.com/openai/v1",
      });
      return { model: groq(modelId), provider: "groq", modelId };
    }
    case "openrouter": {
      if (!config.openrouterApiKey) {
        throw new Error("OPENROUTER_API_KEY is required when LLM_PROVIDER=openrouter");
      }
      const openrouter = createOpenAI({
        apiKey: config.openrouterApiKey,
        baseURL: "https://openrouter.ai/api/v1",
      });
      return { model: openrouter(modelId), provider: "openrouter", modelId };
    }
  }
}

export function classifyLlmError(err: unknown): {
  readonly code: string;
  readonly message: string;
} {
  const status =
    typeof err === "object" && err !== null && "statusCode" in err
      ? Number((err as { statusCode?: unknown }).statusCode)
      : typeof err === "object" && err !== null && "status" in err
        ? Number((err as { status?: unknown }).status)
        : undefined;

  const rawMessage = err instanceof Error ? err.message : String(err);

  if (status === 429 || /rate\s*limit|quota|too many requests|resource_exhausted/i.test(rawMessage)) {
    return {
      code: "LLM_RATE_LIMITED",
      message:
        "The AI model is temporarily rate-limited. Please wait a few seconds and try again.",
    };
  }
  if (status === 401 || status === 403 || /api[_\s]?key|unauthorized|invalid.*key/i.test(rawMessage)) {
    return {
      code: "LLM_AUTH_ERROR",
      message:
        "The configured LLM provider API key is missing or invalid. Please check server configuration.",
    };
  }
  if (status === 404 || /model.*(not\s*found|no longer available)/i.test(rawMessage)) {
    return {
      code: "LLM_MODEL_NOT_FOUND",
      message:
        "The configured LLM model is unavailable for this API key. Please update GEMINI_MODEL or LLM_MODEL.",
    };
  }
  if (/timeout|timed out|abort|ECONNRESET|ENOTFOUND|fetch failed/i.test(rawMessage)) {
    return {
      code: "LLM_TIMEOUT",
      message: "The AI model request timed out. Please try again.",
    };
  }
  return {
    code: "LLM_ERROR",
    message: "Genie ran into a temporary error while responding. Please try again.",
  };
}
