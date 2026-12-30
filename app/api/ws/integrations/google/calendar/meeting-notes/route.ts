import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parentRefSchema } from '@/lib/workspace/shared/schemas';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { createMeetingNotes } from '@/lib/workspace/server/google/workspaceOps';

const schema = z.object({
  calendarId: z.string().min(1).max(300).default('primary'),
  eventId: z.string().min(1).max(1024),
  parent: parentRefSchema.default({ type: 'private' }),
});

/** POST { calendarId, eventId, parent? } — "Create meeting notes" from a Calendar event. */
export async function POST(request: Request) {
  return handle('google.calendar.meetingNotes', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    return NextResponse.json(await createMeetingNotes(ctx, input), { status: 201 });
  });
}
