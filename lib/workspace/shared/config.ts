/**
 * Workspace-wide constants. Pure module: safe to import from the browser, Next.js
 * route handlers, Cloud Functions and the (future) collab server.
 */

/** Product name. Keep every user-facing mention of the workspace product behind this constant. */
export const APP_NAME = 'Mustard Workspace';

/**
 * The single workspace MustardHQ runs today. It deliberately reuses the CRM's shared
 * organization id (MUSTARD_WORKSPACE_ID, default `org_mustard`) so CRM members map 1:1
 * to workspace members. See docs/decisions.md (ADR-003).
 */
export const DEFAULT_WORKSPACE_ID =
  process.env.NEXT_PUBLIC_MUSTARD_WORKSPACE_ID || process.env.MUSTARD_WORKSPACE_ID || 'org_mustard';

/** Prefix for every Firestore collection the workspace owns (never collides with the CRM). */
export const WS_PREFIX = 'ws_';

export const COLLECTIONS = {
  workspaces: 'ws_workspaces',
  members: 'ws_members',
  teamspaces: 'ws_teamspaces',
  pages: 'ws_pages',
  databases: 'ws_databases',
  views: 'ws_views',
  favorites: 'ws_favorites',
  recents: 'ws_recents',
  activity: 'ws_activity',
  notifications: 'ws_notifications',
  versions: 'ws_versions',
  threads: 'ws_comment_threads',
  comments: 'ws_comments',
  presence: 'ws_presence',
  audit: 'ws_audit',
  pageStats: 'ws_page_stats',
  pageViewers: 'ws_page_viewers',
  /** Outgoing email, in the format of the "Trigger Email from Firestore" extension. */
  mail: 'ws_mail',
  // Phase 3
  reminders: 'ws_reminders',
  automations: 'ws_automations',
  automationRuns: 'ws_automation_runs',
  integrations: 'ws_integrations',
  /** Encrypted OAuth refresh tokens, {uid}_google. Server-only. */
  oauthSecrets: 'ws_secrets_oauth',
  calendarLinks: 'ws_calendar_links',
  /** Google Calendar push-notification channels (events.watch). Server-only. */
  calendarChannels: 'ws_calendar_channels',
  chatWebhooks: 'ws_chat_webhooks',
  /** Webhook URLs and other integration secrets, keyed like the public doc. Server-only. */
  integrationSecrets: 'ws_secrets_integrations',
  // Phase 4
  /** AI usage counters per member and month, plus the workspace total. Server-only. */
  aiUsage: 'ws_ai_usage',
  /** Page text chunks with embeddings for Ask the workspace (RAG). Server-only. */
  embeddings: 'ws_embeddings',
  /** Ask / agent chat sessions, private to their owner. */
  aiChats: 'ws_ai_chats',
  /** Long-running AI jobs ("Fill all rows", meeting transcription) with progress. */
  aiJobs: 'ws_ai_jobs',
  /** Per-page search-index state + debounce queue for embeddings ({pageId}). Server-only. */
  aiIndex: 'ws_ai_index',
  /** Workspace agent write proposals awaiting confirmation, and their undo data. Server-only. */
  aiActions: 'ws_ai_actions',
  /** Workspace export ZIPs (admins). */
  exports: 'ws_exports',
} as const;

/** AI limits when the workspace hasn't set its own (tokens are input + output). */
export const DEFAULT_AI_LIMITS = {
  userMonthlyTokens: 2_000_000,
  workspaceMonthlyTokens: 20_000_000,
  perMinute: 20,
} as const;

/** Run log retention for automations (days). */
export const AUTOMATION_RUN_RETENTION_DAYS = 30;

/** Default reminder time for all-day dates (HH:mm, workspace timezone). */
export const DEFAULT_REMINDER_TIME = '09:00';

/** Default teamspace every workspace member belongs to (created on bootstrap). */
export const GENERAL_TEAMSPACE_SUFFIX = 'general';

export const DEFAULT_TIMEZONE = 'Africa/Lagos';

/** Max upload size for files in pages (bytes). Mirrored in storage.rules. */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** Largest single content update a client may send (REST save or collab message). */
export const MAX_CONTENT_UPDATE_BYTES = 5 * 1024 * 1024;

/** Pages stay in Trash this long before the purge job deletes them. */
export const TRASH_RETENTION_DAYS = 30;

/** Databases up to this size are queried client-side with the shared query engine. */
export const CLIENT_QUERY_ROW_LIMIT = 5000;

/** Characters kept in `plainTextPreview`. */
export const PREVIEW_CHARS = 500;

/** Characters of full text kept for search (`searchText`). */
export const SEARCH_TEXT_CHARS = 50_000;

/** Minimum time between automatic content versions of a page. */
export const VERSION_INTERVAL_MS = 10 * 60 * 1000;

/** Versions are kept this long; older ones are thinned to one per day, then deleted. */
export const VERSION_RETENTION_DAYS = 30;

/** Presence heartbeat interval and the age after which someone counts as gone. */
export const PRESENCE_HEARTBEAT_MS = 45_000;
export const PRESENCE_STALE_MS = 120_000;

/** Storage path of a content version. */
export const versionPath = (pageId: string, at: string) => `versions/${pageId}/${at.replace(/[:.]/g, '-')}.bin`;

/** Yjs fragment name holding a page's blocks. */
export const YDOC_FRAGMENT = 'blocks';

/** Storage path of a page's latest merged Yjs state. */
export const ydocSnapshotPath = (pageId: string) => `ydocs/${pageId}/snapshot.bin`;

/** Storage folder for files uploaded into a page. */
export const uploadFolder = (workspaceId: string, pageId: string) => `uploads/${workspaceId}/${pageId}`;

/** Hosts allowed in the web-embed block (iframe allowlist, see §10 Security). */
export const EMBED_HOST_ALLOWLIST = [
  'www.youtube.com',
  'youtube.com',
  'youtu.be',
  'www.youtube-nocookie.com',
  'www.figma.com',
  'figma.com',
  'www.google.com',
  'maps.google.com',
  'www.loom.com',
  'loom.com',
  'docs.google.com',
  'drive.google.com',
  'calendar.google.com',
  'player.vimeo.com',
  'vimeo.com',
] as const;
