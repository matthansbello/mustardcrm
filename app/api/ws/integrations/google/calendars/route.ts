import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listCalendars } from '@/lib/workspace/server/google/calendar';
import { google, token } from '@/lib/workspace/server/google/workspaceOps';

/** GET /api/ws/integrations/google/calendars — calendars the caller can add events to. */
export async function GET(request: Request) {
  return handle('google.calendars', async () => {
    const ctx = await getWsContext(request);
    const tok = await token(ctx, 'calendar');
    const calendars = await google(() => listCalendars(tok, 'writer'));
    return NextResponse.json({ calendars: calendars.map((c) => ({ id: c.id, summary: c.summary, primary: !!c.primary, accessRole: c.accessRole, backgroundColor: c.backgroundColor || null })) });
  });
}
