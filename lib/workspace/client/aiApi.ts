'use client';
/**
 * Client helpers for the AI routes (app/api/ws/ai/*). `streamAi` reads the NDJSON stream
 * written by aiStreamResponse(); `aiRequest` is a plain JSON call.
 */
import { auth } from '@/lib/firebase/client';
import { ApiError, wsRequest } from './api';

export interface AiStreamDone {
  type: 'done';
  [key: string]: unknown;
}

/** Friendly messages for the AI error codes the server returns. */
export function aiErrorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof DOMException && err.name === 'AbortError') return 'Stopped.';
  return err instanceof Error ? err.message : 'The AI request failed.';
}

export async function streamAi(
  path: string,
  body: unknown,
  opts: { onChunk: (text: string, full: string) => void; signal?: AbortSignal }
): Promise<AiStreamDone & { text: string }> {
  const user = auth.currentUser;
  if (!user) throw new ApiError('Sign in to continue.', 401, 'unauthenticated');
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.code);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let done: AiStreamDone | null = null;
  for (;;) {
    const { value, done: finished } = await reader.read();
    if (value) buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      const event = JSON.parse(line) as { type: string; text?: string; error?: string; code?: string };
      if (event.type === 'chunk' && event.text) {
        full += event.text;
        opts.onChunk(event.text, full);
      } else if (event.type === 'error') {
        throw new ApiError(event.error || 'The AI request failed.', 500, event.code);
      } else if (event.type === 'done') {
        done = event as AiStreamDone;
      }
    }
    if (finished) break;
  }
  if (!done) throw new ApiError('The AI response was cut off. Try again.', 500, 'ai_incomplete');
  return { ...done, text: full };
}

export function aiRequest<T>(path: string, body: unknown): Promise<T> {
  return wsRequest<T>(path, { method: 'POST', body: JSON.stringify(body) });
}
