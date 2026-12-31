import { after, NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { requireAi } from '@/lib/workspace/server/ai/guard';
import { processMeetingNotes, startMeetingNotes } from '@/lib/workspace/server/ai/meetingNotes';

const bodySchema = z.object({
  pageId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  blockId: z.string().max(64).default(''),
  storagePath: z.string().min(1).max(400),
});

/** Transcription of long recordings runs after the response (see `after`). */
export const maxDuration = 300;

/**
 * POST: start AI meeting notes for a recording already uploaded to the page's Storage folder.
 * Returns `{ job }` at once; the block polls GET /api/ws/ai/meeting-notes/{jobId}.
 */
export async function POST(request: Request) {
  return handle('ai.meeting_notes.start', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => bodySchema.parse(d));
    const guard = await requireAi(ctx, 'meeting_notes');
    const job = await startMeetingNotes(ctx, guard, input);
    after(() => processMeetingNotes(ctx, guard, job));
    return NextResponse.json({ job }, { status: 202 });
  });
}
