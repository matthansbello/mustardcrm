/**
 * Google implementations of the automation engine's ports (lib/workspace/core/ports.ts).
 *
 * Framework-free on purpose (no `server-only`, no `@/` imports) so the automation worker can
 * use them from Cloud Functions as well as from Next.js routes. `googleChatPort` /
 * `googleCalendarPort` use the default firebase-admin app, resolved at call time (the Next.js
 * server initialises it in lib/firebase/admin.ts, the functions in their index.ts); use
 * `createGooglePorts(db)` to pass a Firestore instance explicitly.
 */
import { createHash } from 'node:crypto';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import type { GoogleCalendarPort, GoogleChatPort } from '../../core/ports';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../shared/config';
import { newId } from '../../shared/ids';
import { safeTimeZone } from '../../shared/query/dates';
import { insertEvent, patchEvent } from './calendar';
import { eventTimes, meetLink, type GoogleEventBody } from './calendarMapping';
import { appBaseUrl } from './env';
import { isNotFound } from './http';
import { sendToChatWebhook } from './chat';
import { rowUrl, type StoredCalendarLink } from './calendarSync';
import { getAccessToken } from './tokens';


function chatPort(db: () => Firestore): GoogleChatPort {
  return {
    async sendChatMessage({ workspaceId, webhookId, text }) {
      await sendToChatWebhook(db(), { workspaceId, webhookId, text });
    },
  };
}

function calendarPort(db: () => Firestore): GoogleCalendarPort {
  return {
    async upsertEvent(input) {
      const firestore = db();
      const token = await getAccessToken(firestore, input.ownerUid, 'calendar');
      const wsSnap = await firestore.collection(COLLECTIONS.workspaces).doc(input.workspaceId).get();
      const tz = safeTimeZone((wsSnap.get('settings.timezone') as string | undefined) || DEFAULT_TIMEZONE);
      const start = input.allDay ? input.start.slice(0, 10) : input.start;
      const end = input.end ? (input.allDay ? input.end.slice(0, 10) : input.end) : null;
      const times = eventTimes({ start, end }, tz);
      if (!times) throw new Error('The row has no valid date for the calendar event.');

      // One event per (row, calendar) for automation-created events, separate from property sync links.
      const key = createHash('sha256').update(input.calendarId).digest('hex').slice(0, 12);
      const linkRef = firestore.collection(COLLECTIONS.calendarLinks).doc(`auto_${input.page.id}_${key}`);
      const linkSnap = await linkRef.get();
      const link = linkSnap.exists ? (linkSnap.data() as StoredCalendarLink) : null;

      const url = rowUrl(appBaseUrl(), input.workspaceId, input.page.id);
      const body: GoogleEventBody = {
        summary: (input.title || input.page.title || 'Untitled').slice(0, 1000),
        description: [`Open in Mustard Workspace: ${url}`, input.description ? `\n${input.description}` : ''].join('').slice(0, 8000),
        start: times.start,
        end: times.end,
        source: { title: 'Mustard Workspace', url },
        extendedProperties: { private: { wsPageId: input.page.id, wsAutomation: '1' } },
      };
      const emails = [...new Set(input.attendeeEmails.map((e) => e.trim().toLowerCase()).filter(Boolean))].slice(0, 100);
      if (emails.length) body.attendees = emails.map((email) => ({ email }));
      if (input.addMeet && !link?.hasMeet) {
        body.conferenceData = { createRequest: { requestId: `${input.page.id}-${newId(8)}`, conferenceSolutionKey: { type: 'hangoutsMeet' } } };
      }
      const notify = emails.length ? 'all' : 'none';

      let event;
      if (link && link.calendarId === input.calendarId) {
        try {
          event = await patchEvent(token, input.calendarId, link.googleEventId, body, notify);
        } catch (err) {
          if (!isNotFound(err)) throw err;
          event = await insertEvent(token, input.calendarId, body, notify);
        }
      } else {
        event = await insertEvent(token, input.calendarId, body, notify);
      }
      const now = new Date().toISOString();
      const stored: StoredCalendarLink = {
        id: linkRef.id,
        workspaceId: input.workspaceId,
        pageId: input.page.id,
        databaseId: input.page.databaseId || '',
        propertyId: 'automation',
        calendarId: input.calendarId,
        googleEventId: event.id,
        etag: event.etag || '',
        lastSyncedAt: now,
        direction: 'push',
        ownerUid: input.ownerUid,
        contentHash: '',
        timesHash: '',
        attendeesHash: '',
        hasMeet: !!input.addMeet || !!link?.hasMeet,
        htmlLink: event.htmlLink || null,
        meetLink: meetLink(event) || link?.meetLink || null,
      };
      await linkRef.set(stored);
      return { eventId: event.id, htmlLink: event.htmlLink };
    },
  };
}

export function createGooglePorts(db: Firestore): { chat: GoogleChatPort; calendar: GoogleCalendarPort } {
  return { chat: chatPort(() => db), calendar: calendarPort(() => db) };
}

export const googleChatPort: GoogleChatPort = chatPort(() => getFirestore());
export const googleCalendarPort: GoogleCalendarPort = calendarPort(() => getFirestore());
