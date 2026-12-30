/**
 * Seams between the automation engine (lib/workspace/core/automations) and the Google
 * integrations (lib/workspace/server/google). The engine depends only on these interfaces;
 * the Cloud Function / route that runs automations passes real implementations. Keeping the
 * engine free of Google SDK imports keeps it unit-testable and lets each side be built and
 * tested on its own.
 */
import type { Page } from '../shared/types';

export interface GoogleChatPort {
  /** Post a plain-text message to a configured Google Chat webhook (ws_chat_webhooks/{id}). */
  sendChatMessage(input: { workspaceId: string; webhookId: string; text: string }): Promise<void>;
}

export interface GoogleCalendarPort {
  /**
   * Create or update the calendar event for a row, using `ownerUid`'s Google connection.
   * Returns the event id. Throws a readable Error when the account isn't connected.
   */
  upsertEvent(input: {
    workspaceId: string;
    ownerUid: string;
    calendarId: string;
    page: Page;
    title: string;
    start: string;
    end?: string | null;
    allDay: boolean;
    attendeeEmails: string[];
    addMeet: boolean;
    description: string;
  }): Promise<{ eventId: string; htmlLink?: string }>;
}

export interface EmailPort {
  /** Queue an email (ws_mail, Trigger Email extension). No-op when email is disabled. */
  sendEmail(input: { to: string[]; subject: string; text: string; html?: string }): Promise<void>;
}

export interface OutboundWebhookPort {
  /** POST JSON to an https URL with a short timeout. Must refuse non-https and private addresses. */
  post(url: string, body: unknown): Promise<{ status: number }>;
}

export interface AiPort {
  /** Phase 4. Until then implementations throw "AI autofill is not available yet". */
  autofill(input: { workspaceId: string; page: Page; propertyIds: string[] }): Promise<void>;
}

export interface IntegrationPorts {
  chat: GoogleChatPort;
  calendar: GoogleCalendarPort;
  email: EmailPort;
  webhook: OutboundWebhookPort;
  ai: AiPort;
}
