import { NextResponse } from 'next/server';
import { runButton } from '@/lib/workspace/server/automations';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { automationRunButtonSchema } from '@/lib/workspace/shared/automationSchemas';

/**
 * POST /api/ws/automations/run: a button click. `{ kind: 'property', pageId, propertyId }`
 * (button property), `{ kind: 'automation', pageId, automationId }` (button_clicked
 * automation) or `{ kind: 'block', pageId, actions }` (button block). The caller needs edit
 * access to the page; actions run with the caller's access.
 */
export async function POST(request: Request) {
  return handle('automations.run', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => automationRunButtonSchema.parse(d));
    return NextResponse.json(await runButton(ctx, input, new URL(request.url).origin));
  });
}
