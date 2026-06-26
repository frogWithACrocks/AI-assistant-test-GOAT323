// Shared AI provider configuration.
//
// The app works with any OpenAI-compatible API. By default it uses Groq,
// which offers a generous FREE tier for both Whisper transcription and
// chat models. You can switch to OpenAI by setting AI_PROVIDER=openai.

export type ProviderConfig = {
  baseUrl: string;
  apiKey: string;
  transcribeModel: string;
  chatModel: string;
  provider: "groq" | "openai";
};

export function getProviderConfig(): ProviderConfig {
  const provider =
    (process.env.AI_PROVIDER as "groq" | "openai" | undefined) ||
    (process.env.GROQ_API_KEY ? "groq" : "openai");

  if (provider === "openai") {
    return {
      provider: "openai",
      baseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      apiKey: process.env.OPENAI_API_KEY || "",
      transcribeModel: process.env.TRANSCRIBE_MODEL || "whisper-1",
      chatModel: process.env.CHAT_MODEL || "gpt-4o-mini",
    };
  }

  // Default: Groq (free tier)
  return {
    provider: "groq",
    baseUrl: process.env.GROQ_BASE_URL || "https://api.groq.com/openai/v1",
    apiKey: process.env.GROQ_API_KEY || "",
    transcribeModel: process.env.TRANSCRIBE_MODEL || "whisper-large-v3-turbo",
    chatModel: process.env.CHAT_MODEL || "llama-3.3-70b-versatile",
  };
}

export const N8N_TRANSCRIBE_WEBHOOK_URL =
  process.env.N8N_TRANSCRIBE_WEBHOOK_URL || "";
export const N8N_SUMMARIZE_WEBHOOK_URL =
  process.env.N8N_SUMMARIZE_WEBHOOK_URL || "";
