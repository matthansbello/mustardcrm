/**
 * Gemini through Genkit (notionprd.md §9.2). Loaded lazily so code paths that never call AI
 * don't pay for Genkit's start-up, and so a missing key fails with AiUnavailableError.
 */
import type { ZodType } from 'zod';
import { aiModels } from './config';
import {
  AiOutputError,
  AiUnavailableError,
  type AiEmbedResult,
  type AiProvider,
  type AiRequest,
  type AiResult,
  type AiToolCall,
  type AiUsage,
} from './provider';

type GenkitModule = typeof import('genkit');
type GoogleModule = typeof import('@genkit-ai/google-genai');
type GenkitInstance = ReturnType<GenkitModule['genkit']>;

let cached: Promise<{ ai: GenkitInstance; google: GoogleModule['googleAI']; z: GenkitModule['z'] }> | null = null;

async function load() {
  if (!cached) {
    cached = (async () => {
      const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
      if (!apiKey) throw new AiUnavailableError();
      const [{ genkit, z }, { googleAI }] = await Promise.all([import('genkit'), import('@genkit-ai/google-genai')]);
      const ai = genkit({ plugins: [googleAI({ apiKey })] });
      return { ai, google: googleAI, z };
    })();
    cached.catch(() => {
      cached = null;
    });
  }
  return cached;
}

const modelName = (req: Pick<AiRequest, 'tier'>) => (req.tier === 'fast' ? aiModels().fastModel : aiModels().smartModel);

// Genkit's message/part types are wide unions; we build plain objects matching MessageData.
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Genkit Part union is not exported in a usable form
type Part = any;

function toMessages(req: AiRequest): { role: 'user' | 'model' | 'tool'; content: Part[] }[] {
  const out: { role: 'user' | 'model' | 'tool'; content: Part[] }[] = req.messages.map((m, i) => {
    const content: Part[] = [{ text: m.text }];
    // Media goes with the last user turn.
    if (i === req.messages.length - 1 && m.role === 'user' && req.media?.length) {
      for (const media of req.media) {
        content.push({ media: { contentType: media.mimeType, url: media.uri ?? `data:${media.mimeType};base64,${media.data}` } });
      }
    }
    return { role: m.role, content };
  });
  if (req.toolResults?.calls.length) {
    out.push({
      role: 'model',
      content: req.toolResults.calls.map((c) => ({ toolRequest: { name: c.name, ref: c.ref, input: c.args } })),
    });
    out.push({
      role: 'tool',
      content: req.toolResults.results.map((r) => ({ toolResponse: { name: r.name, ref: r.ref, output: r.output } })),
    });
  }
  return out;
}

function usageOf(model: string, usage: { inputTokens?: number; outputTokens?: number } | undefined, fallbackIn: number, fallbackOut: number): AiUsage {
  return {
    model,
    inputTokens: Math.max(0, Math.round(usage?.inputTokens ?? fallbackIn)),
    outputTokens: Math.max(0, Math.round(usage?.outputTokens ?? fallbackOut)),
  };
}

function finish(reason: string | undefined, toolCalls: AiToolCall[]): AiResult['finishReason'] {
  if (toolCalls.length) return 'tool_calls';
  if (reason === 'stop' || reason === 'length' || reason === 'blocked') return reason;
  return 'other';
}

async function options(req: AiRequest) {
  const { ai, google } = await load();
  const model = modelName(req);
  const tools = req.tools?.map((t) =>
    // The model only *requests* tools (returnToolRequests); the caller runs them after the
    // user confirms, so these actions have no implementation.
    ai.dynamicTool({ name: t.name, description: t.description, inputJsonSchema: t.parameters as never })
  );
  return {
    ai,
    model,
    opts: {
      model: google.model(model),
      system: req.system,
      messages: toMessages(req),
      config: { temperature: req.temperature ?? 0.4, maxOutputTokens: req.maxOutputTokens ?? 2048 },
      ...(tools?.length ? { tools, returnToolRequests: true } : {}),
      abortSignal: req.signal,
    },
  };
}

const promptChars = (req: AiRequest) => req.system.length + req.messages.reduce((n, m) => n + m.text.length, 0);

function toolCallsOf(requests: { toolRequest: { name: string; input?: unknown; ref?: string } }[]): AiToolCall[] {
  return requests.map((r) => ({ name: r.toolRequest.name, args: r.toolRequest.input ?? {}, ref: r.toolRequest.ref }));
}

export const genkitProvider: AiProvider = {
  name: 'genkit',

  async generate(req) {
    const { ai, model, opts } = await options(req);
    const res = await ai.generate(opts as never);
    const toolCalls = toolCallsOf(res.toolRequests as never);
    return {
      text: res.text,
      toolCalls,
      usage: usageOf(model, res.usage, promptChars(req) / 4, res.text.length / 4),
      finishReason: finish(res.finishReason, toolCalls),
    };
  },

  async stream(req, onChunk) {
    const { ai, model, opts } = await options(req);
    const { stream, response } = ai.generateStream(opts as never);
    for await (const chunk of stream) {
      if (chunk.text) onChunk(chunk.text);
    }
    const res = await response;
    const toolCalls = toolCallsOf(res.toolRequests as never);
    return {
      text: res.text,
      toolCalls,
      usage: usageOf(model, res.usage, promptChars(req) / 4, res.text.length / 4),
      finishReason: finish(res.finishReason, toolCalls),
    };
  },

  async generateObject<T>(req: AiRequest, schema: ZodType<T>) {
    const { ai, model, opts } = await options(req);
    // Ask for JSON and validate with our own (zod v4) schema: Genkit bundles its own zod.
    const res = await ai.generate({ ...(opts as object), output: { format: 'json' } } as never);
    const raw = res.output ?? safeJson(res.text);
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new AiOutputError('The AI returned an unexpected answer. Try again.');
    return { value: parsed.data, usage: usageOf(model, res.usage, promptChars(req) / 4, res.text.length / 4) };
  },

  async embed(texts, kind): Promise<AiEmbedResult> {
    const { ai, google } = await load();
    const { embeddingModel, embeddingDimensions } = aiModels();
    // gemini-embedding-2 takes the task inside the text rather than as task_type.
    const prefix = kind === 'query' ? 'task: search result | query: ' : 'title: none | text: ';
    const embedder = google.embedder(embeddingModel as `gemini-embedding-${string}`, { outputDimensionality: embeddingDimensions });
    const results = await ai.embedMany({ embedder, content: texts.map((t) => prefix + t) });
    const chars = texts.reduce((n, t) => n + t.length, 0);
    return {
      vectors: results.map((r) => r.embedding),
      usage: { model: embeddingModel, inputTokens: Math.ceil(chars / 4), outputTokens: 0 },
    };
  },
};

function safeJson(text: string): unknown {
  const trimmed = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}
