import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { getMeetingNotesJob } from '@/lib/workspace/server/ai/meetingNotes';

type Params = { params: Promise<{ jobId: string }> };

/** GET: progress and (when done) the notes, for anyone who can view the host page. */
export async function GET(request: Request, { params }: Params) {
  return handle('ai.meeting_notes.get', async () => {
    const { jobId } = await params;
    const ctx = await getWsContext(request);
    const job = await getMeetingNotesJob(ctx, jobId);
    return NextResponse.json({
      job: { id: job.id, status: job.status, stage: job.stage, progress: job.progress, result: job.result, error: job.error, pageId: job.pageId, createdBy: job.createdBy, updatedAt: job.updatedAt },
    });
  });
}
