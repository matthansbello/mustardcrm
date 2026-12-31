import 'server-only';
/** Maps model failures in JSON (non-streaming) AI routes to friendly responses. */
import { NextResponse } from 'next/server';
import { AiOutputError, AiUnavailableError } from '@/lib/workspace/core/ai/provider';

export async function aiJsonError(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof AiOutputError) return NextResponse.json({ error: err.message, code: 'ai_output' }, { status: 502 });
    if (err instanceof AiUnavailableError) return NextResponse.json({ error: err.message, code: 'ai_unavailable' }, { status: 503 });
    throw err;
  }
}
