/**
 * AI model configuration (notionprd.md §9.2). Framework-free: used by the Next.js routes and
 * the workspace Cloud Functions alike.
 *
 * Model IDs were checked against the Gemini API model list on 2026-12-30 (docs/decisions.md,
 * ADR-026). Each can be overridden by an environment variable, so switching models needs no
 * code change:
 *
 *   WS_AI_FAST_MODEL        short, frequent calls (editor actions, smart search, autofill)
 *   WS_AI_SMART_MODEL       generation, Q&A answers, the agent, meeting notes
 *   WS_AI_EMBEDDING_MODEL   page chunks and questions for Ask the workspace
 *   WS_AI_IMAGE_MODEL       cover images; empty (the default) hides the feature
 *
 * Changing the embedding model or its dimensions needs a re-index (the vector spaces differ):
 * Settings → AI → Rebuild search index.
 */

const env = (name: string): string | undefined => {
  const v = typeof process !== 'undefined' ? process.env[name] : undefined;
  return v && v.trim() ? v.trim() : undefined;
};

export interface AiModelConfig {
  fastModel: string;
  smartModel: string;
  embeddingModel: string;
  /** Output dimensions requested from the embedding model (also the vector index size). */
  embeddingDimensions: number;
  /** Null hides image generation. */
  imageModel: string | null;
}

export function aiModels(): AiModelConfig {
  return {
    fastModel: env('WS_AI_FAST_MODEL') ?? 'gemini-3.5-flash-lite',
    smartModel: env('WS_AI_SMART_MODEL') ?? 'gemini-3.8-flash',
    embeddingModel: env('WS_AI_EMBEDDING_MODEL') ?? 'gemini-embedding-2',
    embeddingDimensions: EMBEDDING_DIMENSIONS,
    imageModel: env('WS_AI_IMAGE_MODEL') ?? null,
  };
}

/** Must match the vector index on ws_embeddings.embedding in firestore.indexes.json. */
export const EMBEDDING_DIMENSIONS = 768;

/**
 * Estimated USD per 1M tokens, for the admin cost dashboard only (never for billing). From the
 * Gemini API pricing page, 2026-12-30; unknown models fall back to the smart model's price.
 */
export const AI_PRICES: Record<string, { input: number; output: number }> = {
  'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
  'gemini-3.8-flash': { input: 1.5, output: 7.5 },
  'gemini-helium': { input: 1.5, output: 7.5 },
  'gemini-4-neon': { input: 3, output: 15 },
  'gemini-4-carbon': { input: 4, output: 20 },
  'gemini-embedding-2': { input: 0.2, output: 0 },
};

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const price = AI_PRICES[model] ?? AI_PRICES['gemini-4-neon'];
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/** True when a real model is configured (an API key) or the fake provider is on. */
export function aiConfigured(): boolean {
  return !!(env('GEMINI_API_KEY') || env('GOOGLE_API_KEY') || env('WS_AI_FAKE') === '1');
}

/** Rough token estimate (≈4 characters per token) for budgeting prompts before a call. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Most page text sent with one request (characters). Longer content is truncated. */
export const MAX_CONTEXT_CHARS = 120_000;
