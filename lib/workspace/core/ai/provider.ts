/**
 * The model interface every AI feature uses. Two implementations:
 *  - genkitProvider (Gemini through Genkit), when GEMINI_API_KEY is set;
 *  - fakeProvider (deterministic, offline), when WS_AI_FAKE=1 and in unit tests.
 * Features never import Genkit directly, so they can be tested without a network.
 */
import type { ZodType } from 'zod';

export type AiModelTier = 'fast' | 'smart';

export interface AiMessage {
  role: 'user' | 'model';
  text: string;
}

/** A tool the model may ask to call (the agent). Arguments are validated by `schema`. */
export interface AiToolSpec {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  name: string;
  args: unknown;
  /** Provider reference, echoed back with the tool's result. */
  ref?: string;
}

export interface AiToolResult {
  name: string;
  ref?: string;
  output: unknown;
}

export interface AiRequest {
  tier: AiModelTier;
  /** System instructions (always include AI_SYSTEM_GUARD; see prompts.ts). */
  system: string;
  /** Conversation so far; the last item is the user's turn. */
  messages: AiMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  /** Agent: tools the model may request. The provider never runs them itself. */
  tools?: AiToolSpec[];
  /** Agent: results of tool calls the model asked for in the previous turn. */
  toolResults?: { calls: AiToolCall[]; results: AiToolResult[] };
  /** Inline media (meeting audio): base64 data with its MIME type, or a Files API URI. */
  media?: { mimeType: string; data?: string; uri?: string }[];
  signal?: AbortSignal;
}

export interface AiUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface AiResult {
  text: string;
  toolCalls: AiToolCall[];
  usage: AiUsage;
  /** 'blocked' when the provider's safety filters stopped the answer. */
  finishReason: 'stop' | 'length' | 'blocked' | 'tool_calls' | 'other';
}

export interface AiEmbedResult {
  vectors: number[][];
  usage: AiUsage;
}

export interface AiProvider {
  readonly name: 'genkit' | 'fake';
  generate(req: AiRequest): Promise<AiResult>;
  /** Streams text chunks to `onChunk`, then resolves with the full result. */
  stream(req: AiRequest, onChunk: (text: string) => void): Promise<AiResult>;
  /** Structured output, validated against `schema` (throws AiOutputError when invalid). */
  generateObject<T>(req: AiRequest, schema: ZodType<T>): Promise<{ value: T; usage: AiUsage }>;
  /** `kind` selects the task prefix (gemini-embedding-2 takes it inside the text). */
  embed(texts: string[], kind: 'query' | 'document'): Promise<AiEmbedResult>;
  /** Image bytes (PNG/JPEG) from a prompt; only when an image model is configured. */
  generateImage?(prompt: string): Promise<{ mimeType: string; data: Buffer; usage: AiUsage }>;
}

/** No model configured (no API key) or AI is off. Routes map it to 503 `ai_unavailable`. */
export class AiUnavailableError extends Error {
  constructor(message = 'AI is not set up for this workspace yet.') {
    super(message);
  }
}

/** The model's structured output didn't match the expected shape. */
export class AiOutputError extends Error {}
