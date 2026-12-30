import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listEvents } from '@/lib/workspace/server/google/calendar';
import { meetLink } from '@/lib/workspace/server/google/calendarMapping';
import { getAccessToken, GoogleNotConnectedError } from '@/lib/workspace/server/google/tokens';
import { google } from '@/lib/workspace/server/google/workspaceOps';

/**
 * GET /api/ws/integrations/google/calendar/events?timeMin&timeMax&max&calendarId
 * The caller's upcoming events (Home, calendar view overlay). Not connected → { connected: false }.
 */
export async function GET(request: Request) {
  return handle('google.calendar.events', async () => {
    const ctx = await getWsContext(request);
    const params = new URL(request.url).searchParams;
    let tok: string;
    try {
      tok = await getAccessToken(ctx.db, ctx.uid, 'calendar');
    } catch (err) {
      if (err instanceof GoogleNotConnectedError) return NextResponse.json({ connected: false, reason: err.code, events: [] });
      throw err;
    }
    const iso = (v: string | null, fallback: Date) => {
      const ms = v ? Date.parse(v) : NaN;
      return new Date(Number.isNaN(ms) ? fallback.getTime() : ms).toISOString();
    };
    const timeMin = iso(params.get('timeMin'), new Date());
    const timeMax = iso(params.get('timeMax'), new Date(Date.now() + 14 * 86_400_000));
    const max = Math.min(Math.max(Number(params.get('max')) || 10, 1), 250);
    const calendarId = (params.get('calendarId') || 'primary').slice(0, 300);
    const res = await google(() => listEvents(tok, calendarId, { timeMin, timeMax, singleEvents: true, orderBy: 'startTime', maxResults: max }));
    return NextResponse.json({
      connected: true,
      calendarId,
      events: res.items
        .filter((e) => e.status !== 'cancelled')
        .map((e) => ({
          id: e.id,
          summary: e.summary || '(No title)',
          start: e.start?.dateTime || e.start?.date || null,
          end: e.end?.dateTime || e.end?.date || null,
          allDay: !!e.start?.date,
          htmlLink: e.htmlLink || null,
          meetLink: meetLink(e),
          location: e.location || null,
          attendeeCount: (e.attendees || []).length,
          responseStatus: e.attendees?.find((a) => a.self)?.responseStatus || null,
          fromWorkspace: !!e.extendedProperties?.private?.wsPageId,
          pageId: e.extendedProperties?.private?.wsPageId || null,
        })),
    });
  });
}
