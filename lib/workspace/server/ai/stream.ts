import 'server-only';
/**
 * Streaming AI responses as NDJSON (one JSON object per line):
 *   {"type":"chunk","text":"…"}   zero or more
 *   {"type":"done", …extra}        exactly one on success
 *   {"type":"error","error":"…","code":"…"}  instead of done on failure
 * The client reader is `streamAi()` in lib/workspace/client/aiApi.ts.
 *
 * Errors thrown *before* streaming starts (guard, validation) should be thrown normally so
 * `handle()` returns a proper status; this helper covers failures mid-stream.
 */
import { AiOutputError } from '@/lib/workspace/core/ai';
import { HttpError } from '../context';

export type AiStreamEvent =
  | { type: 'chunk'; text: string }
  | ({ type: 'done' } & Record<string, unknown>)
  | { type: 'error'; error: string; code?: string };

export interface AiStreamWriter {
  chunk(text: string): void;
  /** The client receives `{type:'done', ...extra}` after `run` resolves with `extra`. */
}

export function aiStreamResponse(label: string, run: (out: AiStreamWriter, signal: AbortSignal) => Promise<Record<string, unknown> | void>): Response {
  const encoder = new TextEncoder();
  const abort = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: AiStreamEvent) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        } catch {
          // client went away
        }
      };
      try {
        const extra = await run({ chunk: (text) => text && send({ type: 'chunk', text }) }, abort.signal);
        send({ type: 'done', ...(extra ?? {}) });
      } catch (err) {
        if (err instanceof HttpError) send({ type: 'error', error: err.message, code: err.code });
        else if (err instanceof AiOutputError) send({ type: 'error', error: err.message, code: 'ai_output' });
        else {
          console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws-ai', label, message: err instanceof Error ? err.message : String(err) }));
          send({ type: 'error', error: 'The AI request failed. Please try again.', code: 'ai_failed' });
        }
      } finally {
        controller.close();
      }
    },
    cancel() {
      abort.abort();
    },
  });
  return new Response(stream, {
    headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  });
}
