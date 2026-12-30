import { NextResponse } from 'next/server';
import { loadAdmin } from '@/lib/workspace/server/context';
import { handleNotification } from '@/lib/workspace/server/google/calendarSync';
import { appBaseUrl, calendarWebhookUrl } from '@/lib/workspace/server/google/env';

/**
 * POST /api/ws/integrations/google/calendar/notify — Google Calendar push notifications
 * (events.watch). Unauthenticated by design (Google calls it): the channel id + secret token
 * headers are checked against ws_calendar_channels and the body is ignored; changes are read
 * from Google with the channel owner's token. The same logic is deployed as the Cloud Function
 * `wsCalendarNotify`; point WS_CALENDAR_WEBHOOK_URL at whichever you use.
 */
export async function POST(request: Request) {
  try {
    const { adminDb } = await loadAdmin();
    const result = await handleNotification(
      { db: adminDb, appUrl: appBaseUrl(), webhookUrl: calendarWebhookUrl(), log: (m, d) => console.warn(JSON.stringify({ scope: 'ws', label: 'google.notify', m, ...d })) },
      {
        channelId: request.headers.get('x-goog-channel-id'),
        channelToken: request.headers.get('x-goog-channel-token'),
        resourceId: request.headers.get('x-goog-resource-id'),
        resourceState: request.headers.get('x-goog-resource-state'),
      }
    );
    return new NextResponse(null, { status: result.status });
  } catch (err) {
    console.error(JSON.stringify({ severity: 'ERROR', scope: 'ws', label: 'google.notify', message: err instanceof Error ? err.message : String(err) }));
    return new NextResponse(null, { status: 500 });
  }
}
