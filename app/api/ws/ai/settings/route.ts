import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { aiSettingsSchema, updateAiSettings } from '@/lib/workspace/server/ai/settings';

/** POST /api/ws/ai/settings (admins): { aiEnabled?, aiLimits? } → { workspace }. */
export async function POST(request: Request) {
  return handle('ai.settings', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => aiSettingsSchema.parse(d));
    return NextResponse.json({ workspace: await updateAiSettings(ctx, input) });
  });
}
