/**
 * Deterministic offline provider (notionprd.md §12: "Gemini is mocked with a fake model in
 * CI"). Used by unit tests and when WS_AI_FAKE=1, so every AI feature can be exercised
 * without an API key. Behaviour can be scripted per test with `setFakeAiHandler`.
 */
import type { ZodType } from 'zod';
import { EMBEDDING_DIMENSIONS } from './config';
import { AiOutputError, type AiProvider, type AiRequest, type AiResult } from './provider';

export type FakeAiHandler = (req: AiRequest) => Partial<AiResult> & { object?: unknown };

let handler: FakeAiHandler | null = null;

/** Script the fake model's answers (tests). Pass null to restore the default echo. */
export function setFakeAiHandler(h: FakeAiHandler | null) {
  handler = h;
}

const lastUserText = (req: AiRequest) => [...req.messages].reverse().find((m) => m.role === 'user')?.text ?? '';

function answer(req: AiRequest): AiResult & { object?: unknown } {
  const scripted = handler?.(req) ?? {};
  const text = scripted.text ?? `[fake ${req.tier}] ${lastUserText(req).slice(0, 200)}`;
  return {
    text,
    toolCalls: scripted.toolCalls ?? [],
    finishReason: scripted.finishReason ?? (scripted.toolCalls?.length ? 'tool_calls' : 'stop'),
    usage: scripted.usage ?? {
      model: `fake-${req.tier}`,
      inputTokens: Math.ceil((req.system.length + req.messages.reduce((n, m) => n + m.text.length, 0)) / 4),
      outputTokens: Math.ceil(text.length / 4),
    },
    object: scripted.object,
  };
}

/** Bag-of-words hashing embedding: similar texts get similar vectors, so RAG tests are meaningful. */
export function fakeEmbedding(text: string, dims = EMBEDDING_DIMENSIONS): number[] {
  const v = new Array<number>(dims).fill(0);
  for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let h = 2166136261;
    for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
    v[Math.abs(h) % dims] += 1;
  }
  const norm = Math.sqrt(v.reduce((n, x) => n + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

export const fakeProvider: AiProvider = {
  name: 'fake',
  async generate(req) {
    const { object: _object, ...rest } = answer(req);
    return rest;
  },
  async stream(req, onChunk) {
    const { object: _object, ...res } = answer(req);
    for (let i = 0; i < res.text.length; i += 16) onChunk(res.text.slice(i, i + 16));
    return res;
  },
  async generateObject<T>(req: AiRequest, schema: ZodType<T>) {
    const res = answer(req);
    const parsed = schema.safeParse(res.object ?? safeJson(res.text));
    if (!parsed.success) throw new AiOutputError('The AI returned an unexpected answer. Try again.');
    return { value: parsed.data, usage: res.usage };
  },
  async embed(texts) {
    return {
      vectors: texts.map((t) => fakeEmbedding(t)),
      usage: { model: 'fake-embedding', inputTokens: Math.ceil(texts.join('').length / 4), outputTokens: 0 },
    };
  },
};

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
