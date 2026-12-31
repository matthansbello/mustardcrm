import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { pushActionItems } from '@/lib/workspace/server/ai/meetingNotes';

type Params = { params: Promise<{ jobId: string }> };

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const bodySchema = z.object({
  op: z.enum(['preview', 'confirm']),
  databaseId: id,
  personPropertyId: id.nullish(),
  datePropertyId: id.nullish(),
  items: z
    .array(z.object({ task: z.string().min(1).max(2000), assignee: z.string().max(200).nullable(), due: z.string().max(40).nullable() }))
    .min(1)
    .max(100),
});

/** POST: action items → Tasks database rows. `preview` shows matched assignees; `confirm` creates the rows. */
export async function POST(request: Request, { params }: Params) {
  return handle('ai.meeting_notes.tasks', async () => {
    const { jobId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => bodySchema.parse(d));
    return NextResponse.json(await pushActionItems(ctx, jobId, input, input.op === 'confirm'), { status: input.op === 'confirm' ? 201 : 200 });
  });
}
