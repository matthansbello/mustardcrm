import { NextResponse } from 'next/server';
import { createAutomation } from '@/lib/workspace/server/automations';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { automationCreateSchema } from '@/lib/workspace/shared/automationSchemas';

/**
 * POST /api/ws/automations: create a database automation (caller must be able to edit the
 * database). Listing happens client-side through Firestore. For webhook triggers the
 * response carries `webhookUrl` once; only a hash of its secret is stored.
 */
export async function POST(request: Request) {
  return handle('automations.create', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => automationCreateSchema.parse(d));
    return NextResponse.json(await createAutomation(ctx, input, new URL(request.url).origin), { status: 201 });
  });
}
