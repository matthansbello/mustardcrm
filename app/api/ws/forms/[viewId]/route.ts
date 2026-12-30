import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { setFormPublication } from '@/lib/workspace/server/forms';

type Params = { params: Promise<{ viewId: string }> };

const schema = z.object({ action: z.enum(['publish', 'unpublish', 'rotate']) });

/**
 * POST /api/ws/forms/{viewId}: publish / unpublish a form view or issue a new public link.
 * Requires edit access to the database. The server generates the link token.
 */
export async function POST(request: Request, { params }: Params) {
  return handle('forms.publish', async () => {
    const { viewId } = await params;
    const ctx = await getWsContext(request);
    const { action } = await readJson(request, (d) => schema.parse(d));
    return NextResponse.json({ form: await setFormPublication(ctx, viewId, action) });
  });
}
