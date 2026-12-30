import 'server-only';
import type { GoogleCalendarPort, GoogleChatPort } from '@/lib/workspace/core/ports';

/**
 * Google implementations of the automation engine's ports (lib/workspace/core/ports.ts).
 * Starter versions: they fail with a readable message until the Google integration lands.
 */
export const googleChatPort: GoogleChatPort = {
  async sendChatMessage() {
    throw new Error('Google Chat isn’t set up yet.');
  },
};

export const googleCalendarPort: GoogleCalendarPort = {
  async upsertEvent() {
    throw new Error('Google Calendar isn’t connected yet.');
  },
};
