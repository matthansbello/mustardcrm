import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { MAX_RECIPIENTS } from '@/lib/workspace/server/google/gmail';
import { sendPageAsEmail } from '@/lib/workspace/server/google/workspaceOps';

const email = z.string().trim().min(3).max(254);
const schema = z.object({
  pageId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  to: z.array(email).min(1).max(MAX_RECIPIENTS),
  cc: z.array(email).max(MAX_RECIPIENTS).optional(),
  subject: z.string().max(300).optional(),
  message: z.string().max(5000).optional(),
});

/** POST — send a page or database row as an email from the caller's own Gmail account. */
export async function POST(request: Request) {
  return handle('google.gmail.send', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    return NextResponse.json(await sendPageAsEmail(ctx, input));
  });
}
