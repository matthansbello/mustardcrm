'use client';

import { ApiError, wsRequest } from '@/lib/workspace/client/api';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { CalendarSyncConfig, ChatWebhook, Database, FileValue, GoogleFeature, Page, WsIntegration } from '@/lib/workspace/shared/types';

/**
 * Browser client for /api/ws/integrations/google/*. Tokens never reach the browser except the
 * short-lived, drive.file-only access token Google Picker needs.
 */

const BASE = '/api/ws/integrations/google';
const q = (params: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const str = s.toString();
  return str ? `?${str}` : '';
};
const post = <T>(path: string, body: unknown) => wsRequest<T>(`${BASE}${path}`, { method: 'POST', body: JSON.stringify(body) });

/** Error codes the server uses when Google isn't usable yet (show a Connect button). */
export const NOT_CONNECTED_CODES = ['google_not_connected', 'google_scope_missing', 'google_reconnect'];
export const isNotConnected = (err: unknown) => err instanceof ApiError && !!err.code && NOT_CONNECTED_CODES.includes(err.code);

export interface GoogleStatus {
  configured: { oauth: boolean; encryption: 'kms' | 'aes' | null; encryptionError: string | null; picker: boolean; calendarPush: boolean };
  isAdmin: boolean;
  integration: WsIntegration | null;
  features: Record<GoogleFeature, { granted: boolean; enabled: boolean }>;
  calendarSyncs: {
    databaseId: string;
    propertyId: string;
    containerPageId: string;
    databaseTitle: string;
    propertyName: string;
    calendarName: string;
    direction: 'push' | 'two_way';
    enabled: boolean;
    lastSyncAt: string | null;
    lastError: string | null;
  }[];
  sheetsExports: {
    viewId: string;
    databaseId: string;
    containerPageId: string;
    databaseTitle: string;
    spreadsheetUrl: string;
    sheetTitle: string;
    frequency: SheetsFrequency;
    enabled: boolean;
    lastRunAt: string | null;
    lastError: string | null;
    lastRowCount: number | null;
  }[];
}

export interface CalendarOption {
  id: string;
  summary: string;
  primary: boolean;
  accessRole: string;
  backgroundColor: string | null;
}

export interface CalendarSyncStatus {
  config: CalendarSyncConfig;
  isMine: boolean;
  ownerName: string;
  lastSyncAt: string | null;
  lastError: string | null;
  twoWayStatus: 'off' | 'live' | 'nightly' | 'starting';
  channelExpiresAt: string | null;
}

export interface UpcomingEvent {
  id: string;
  summary: string;
  start: string | null;
  end: string | null;
  allDay: boolean;
  htmlLink: string | null;
  meetLink: string | null;
  location: string | null;
  attendeeCount: number;
  responseStatus: string | null;
  fromWorkspace: boolean;
  pageId: string | null;
}

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  iconLink: string | null;
  thumbnailLink: string | null;
  webViewLink: string | null;
  modifiedTime: string | null;
  ownerName: string | null;
}

export type DetectedType = 'title' | 'text' | 'number' | 'checkbox' | 'date' | 'select' | 'multi_select' | 'url' | 'email' | 'phone';
export interface DetectedColumn {
  index: number;
  name: string;
  type: DetectedType;
  options?: string[];
}
export interface SheetPreview {
  spreadsheetTitle: string;
  tab: string;
  columns: DetectedColumn[];
  rowCount: number;
  sample: string[][];
}

export type SheetsFrequency = 'hourly' | 'daily' | 'weekly';
export interface SheetsExportStatus {
  viewId: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  sheetTitle: string;
  frequency: SheetsFrequency;
  enabled: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  lastRowCount: number | null;
  isMine: boolean;
}

export const googleApi = {
  status: () => wsRequest<GoogleStatus>(`${BASE}/status`),
  disconnect: (feature?: GoogleFeature) => post<{ ok: true; revokedAtGoogle?: boolean }>('/disconnect', feature ? { feature } : {}),

  calendars: () => wsRequest<{ calendars: CalendarOption[] }>(`${BASE}/calendars`),
  calendarSync: (databaseId: string, propertyId: string) => wsRequest<{ sync: CalendarSyncStatus | null }>(`${BASE}/calendar-sync${q({ databaseId, propertyId })}`),
  setCalendarSync: (
    databaseId: string,
    propertyId: string,
    config: Pick<CalendarSyncConfig, 'enabled' | 'calendarId' | 'calendarName' | 'direction' | 'addAssigneesAsAttendees' | 'meetPropertyId'> | null
  ) => post<{ config: CalendarSyncConfig | null; pushAvailable?: boolean }>('/calendar-sync', { databaseId, propertyId, config }),
  upcomingEvents: (opts: { timeMin?: string; timeMax?: string; max?: number; calendarId?: string } = {}) =>
    wsRequest<{ connected: boolean; reason?: string; events: UpcomingEvent[] }>(`${BASE}/calendar/events${q(opts)}`),
  createMeetingNotes: (eventId: string, calendarId = 'primary', parent?: ParentRef) => post<{ page: Page }>('/calendar/meeting-notes', { eventId, calendarId, parent }),

  picker: (feature: 'drive' | 'sheets' = 'drive') => wsRequest<{ apiKey: string; appId: string; clientId: string; accessToken: string }>(`${BASE}/picker${q({ feature })}`),
  driveFile: (fileId: string) => wsRequest<{ file: DriveFile }>(`${BASE}/drive/files/${encodeURIComponent(fileId)}`),
  attachDriveFile: (pageId: string, propertyId: string, fileId: string) => post<{ file: FileValue; files: FileValue[] }>('/drive/attach', { pageId, propertyId, fileId }),
  exportToDrive: (pageId: string, format: 'gdoc' | 'pdf') => post<{ fileId: string; name: string; webViewLink: string | null }>('/drive/export', { pageId, format }),

  importDoc: (file: string, parent?: ParentRef) => post<{ page: Page; imageCount: number; skippedImages: number }>('/docs/import', { file, parent }),
  sheetTabs: (spreadsheet: string) =>
    wsRequest<{ spreadsheet: { spreadsheetId: string; title: string; url: string; tabs: { sheetId: number; title: string; index: number }[] } }>(`${BASE}/sheets/tabs${q({ spreadsheet })}`),
  previewSheet: (spreadsheet: string, tab: string) => post<{ preview: SheetPreview }>('/sheets/import', { spreadsheet, tab, dryRun: true }),
  importSheet: (input: { spreadsheet: string; tab: string; parent?: ParentRef; title?: string; columns?: { index: number; type: DetectedType }[] }) =>
    post<{ page: Page; database: Database; created: number }>('/sheets/import', input),
  sheetsExport: (viewId: string) => wsRequest<{ export: SheetsExportStatus | null }>(`${BASE}/sheets/export${q({ viewId })}`),
  setSheetsExport: (input: { viewId: string; spreadsheet?: string | null; sheetTitle?: string; frequency: SheetsFrequency; enabled?: boolean; runNow?: boolean }) =>
    post<{ export: SheetsExportStatus; rows: number | null; error: string | null }>('/sheets/export', input),
  deleteSheetsExport: (viewId: string) => wsRequest<{ ok: true }>(`${BASE}/sheets/export${q({ viewId })}`, { method: 'DELETE' }),

  sendEmail: (input: { pageId: string; to: string[]; cc?: string[]; subject?: string; message?: string }) => post<{ id: string }>('/gmail/send', input),

  chatWebhooks: () => wsRequest<{ webhooks: ChatWebhook[] }>(`${BASE}/chat-webhooks`),
  createChatWebhook: (input: { name: string; url: string; teamspaceId?: string | null; databaseId?: string | null }) => post<{ webhook: ChatWebhook }>('/chat-webhooks', input),
  testChatWebhook: (id: string) => post<{ ok: true }>(`/chat-webhooks/${encodeURIComponent(id)}`, { action: 'test' }),
  deleteChatWebhook: (id: string) => wsRequest<{ ok: true }>(`${BASE}/chat-webhooks/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  directory: (query: string) => wsRequest<{ connected: boolean; people: { name: string; email: string; photoUrl: string | null }[] }>(`${BASE}/directory${q({ q: query })}`),
};

/**
 * Start (incremental) Google authorisation for one feature: the server sets a one-time
 * cookie and returns Google's consent URL; the browser then navigates there and comes back
 * to `returnTo` with ?google=connected|error.
 */
export async function connectGoogle(feature: GoogleFeature, returnTo?: string): Promise<void> {
  const back = returnTo || `${window.location.pathname}${window.location.search}`;
  const { url } = await wsRequest<{ url: string }>(`${BASE}/start${q({ feature, returnTo: back })}`);
  window.location.assign(url);
}

/** Human message for the ?reason= the OAuth callback sends back. */
export function describeConnectError(reason: string | null): string {
  switch (reason) {
    case 'access_denied':
      return 'Google access wasn’t granted.';
    case 'scope_denied':
      return 'Some permissions were unticked on Google’s consent screen, so that feature can’t be turned on. Try again and leave them ticked.';
    case 'session_mismatch':
    case 'invalid_state':
      return 'The Google sign-in expired or was started in another browser. Try again.';
    case 'no_refresh_token':
      return 'Google didn’t grant offline access. Disconnect Google, then connect again.';
    case 'encryption_not_configured':
    case 'not_configured':
      return 'Google integrations aren’t fully configured on the server. Ask an administrator.';
    case 'not_member':
      return 'Only active workspace members can connect Google.';
    default:
      return 'Google connection failed. Try again.';
  }
}

// ---------------------------------------------------------------------------
// Google Picker
// ---------------------------------------------------------------------------

export interface PickedFile {
  id: string;
  name: string;
  mimeType: string;
  url: string;
}

interface PickerDoc {
  id: string;
  name: string;
  mimeType: string;
  url: string;
}
interface PickerResult {
  action: string;
  docs?: PickerDoc[];
}
interface PickerBuilder {
  addView(view: unknown): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setAppId(id: string): PickerBuilder;
  setOrigin(origin: string): PickerBuilder;
  setCallback(cb: (r: PickerResult) => void): PickerBuilder;
  enableFeature(f: unknown): PickerBuilder;
  setTitle(t: string): PickerBuilder;
  build(): { setVisible(v: boolean): void };
}
interface GooglePickerNs {
  PickerBuilder: new () => PickerBuilder;
  DocsView: new (viewId?: unknown) => { setMimeTypes(m: string): unknown; setIncludeFolders(v: boolean): unknown; setSelectFolderEnabled(v: boolean): unknown };
  ViewId: Record<string, unknown>;
  Feature: Record<string, unknown>;
  Action: { PICKED: string; CANCEL: string };
}
interface GapiWindow {
  gapi?: { load(name: string, opts: { callback: () => void; onerror?: () => void }): void };
  google?: { picker?: GooglePickerNs };
}

let pickerLoad: Promise<GooglePickerNs> | null = null;

function loadPickerApi(): Promise<GooglePickerNs> {
  if (pickerLoad) return pickerLoad;
  pickerLoad = new Promise<GooglePickerNs>((resolve, reject) => {
    const w = window as unknown as GapiWindow;
    const ready = () =>
      w.gapi!.load('picker', {
        callback: () => (w.google?.picker ? resolve(w.google.picker) : reject(new Error('Google Picker failed to load.'))),
        onerror: () => reject(new Error('Google Picker failed to load.')),
      });
    if (w.gapi) return ready();
    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.onload = ready;
    script.onerror = () => {
      pickerLoad = null;
      reject(new Error('Couldn’t load Google Picker. Check your connection or content blockers.'));
    };
    document.head.appendChild(script);
  });
  return pickerLoad;
}

const MIME = {
  docs: 'application/vnd.google-apps.document',
  sheets: 'application/vnd.google-apps.spreadsheet',
};

/**
 * Open Google Picker. `kind`: 'any' (Drive files for embeds/attachments), 'docs' (Google Docs
 * for import) or 'sheets' (spreadsheets). Resolves with the picked files ([] when cancelled).
 * Picking a file grants this app drive.file access to it.
 */
export async function openGooglePicker(opts: { kind: 'any' | 'docs' | 'sheets'; multiple?: boolean; title?: string }): Promise<PickedFile[]> {
  const [config, picker] = await Promise.all([googleApi.picker(opts.kind === 'sheets' ? 'sheets' : 'drive'), loadPickerApi()]);
  return new Promise<PickedFile[]>((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS);
    if (opts.kind !== 'any') view.setMimeTypes(MIME[opts.kind]);
    view.setIncludeFolders(true);
    view.setSelectFolderEnabled(false);
    let builder = new picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(config.accessToken)
      .setDeveloperKey(config.apiKey)
      .setAppId(config.appId)
      .setOrigin(window.location.origin)
      .setTitle(opts.title || 'Choose from Google Drive')
      .setCallback((r) => {
        if (r.action === picker.Action.PICKED) resolve((r.docs || []).map((d) => ({ id: d.id, name: d.name, mimeType: d.mimeType, url: d.url })));
        else if (r.action === picker.Action.CANCEL) resolve([]);
      });
    if (opts.multiple) builder = builder.enableFeature(picker.Feature.MULTISELECT_ENABLED);
    builder.build().setVisible(true);
  });
}
