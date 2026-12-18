/**
 * Server-side writers for notifications, the per-page Updates feed, the admin audit log and
 * content versions. Framework-free (Admin SDK types only) so the Next.js routes, the collab
 * server and Cloud Functions all record the same way.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, VERSION_INTERVAL_MS, versionPath } from '../shared/config';
import { newId } from '../shared/ids';
import { principalsFor } from '../shared/permissions';
import {
  DEFAULT_NOTIFICATION_PREFS,
  type Activity,
  type ActivityKind,
  type AuditAction,
  type AuditEntry,
  type NotificationType,
  type Page,
  type PageVersion,
  type WorkspaceMember,
  type WsNotification,
} from '../shared/types';
import type { WsBucket } from './snapshot';
import { describeNotification, notificationLink } from '../shared/notifications';

export { describeNotification, notificationLink };

export interface CoreEnv {
  db: Firestore;
  /** Absolute base URL of the app, for links in emails (e.g. https://crm.example.com). */
  appUrl?: string;
  /** Queue emails in ws_mail (Trigger Email extension). Off unless WS_EMAIL_ENABLED=true. */
  emailEnabled?: boolean;
}

export function coreEnvFromProcess(db: Firestore): CoreEnv {
  return {
    db,
    appUrl: (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_URL || '').replace(/\/$/, '') || undefined,
    emailEnabled: process.env.WS_EMAIL_ENABLED === 'true',
  };
}

const nowIso = () => new Date().toISOString();

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

/** Types that email immediately (others go into the hourly digest). */
export const IMMEDIATE_EMAIL_TYPES: NotificationType[] = ['mention', 'assigned', 'access_request'];

export interface NotifyInput {
  workspaceId: string;
  recipientIds: string[];
  type: NotificationType;
  actorId: string | null;
  page?: Pick<Page, 'id' | 'title' | 'aclReaders'> | null;
  payload?: WsNotification['payload'];
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Create in-app notifications (and queue immediate emails). Recipients who are not active
 * members, who muted the type, who are the actor, or who can't read the page are skipped,
 * so a notification never reveals a page someone can't open.
 */
export async function notify(env: CoreEnv, input: NotifyInput): Promise<number> {
  const { db } = env;
  const recipients = [...new Set(input.recipientIds)].filter((id) => id && id !== input.actorId);
  if (!recipients.length) return 0;

  const memberSnaps = await db.getAll(...recipients.map((uid) => db.collection(COLLECTIONS.members).doc(`${input.workspaceId}_${uid}`)));
  let actorName = 'Someone';
  if (input.actorId && !input.actorId.startsWith('automation:')) {
    const actor = await db.collection(COLLECTIONS.members).doc(`${input.workspaceId}_${input.actorId}`).get();
    actorName = (actor.data() as WorkspaceMember | undefined)?.displayName || actorName;
  } else if (input.actorId?.startsWith('automation:')) actorName = 'An automation';

  const now = nowIso();
  const batch = db.batch();
  let count = 0;
  for (const snap of memberSnaps) {
    const member = snap.data() as (WorkspaceMember & { principals?: string[] }) | undefined;
    if (!member || member.status !== 'active') continue;
    const prefs = { ...DEFAULT_NOTIFICATION_PREFS, ...(member.notificationPrefs || {}) };
    if (prefs.muted.includes(input.type)) continue;
    if (input.page) {
      const principals = member.principals || principalsFor(member.uid, input.workspaceId, member.role, member.teamspaceIds || []);
      const readers = new Set(input.page.aclReaders || []);
      if (!principals.some((p) => readers.has(p))) continue;
    }
    const n: WsNotification = {
      id: newId(),
      workspaceId: input.workspaceId,
      recipientId: member.uid,
      type: input.type,
      pageId: input.page?.id ?? null,
      actorId: input.actorId,
      payload: { pageTitle: input.page?.title || undefined, ...(input.payload || {}) },
      readAt: null,
      archivedAt: null,
      emailedAt: null,
      createdAt: now,
    };
    // Firestore rejects undefined values.
    n.payload = JSON.parse(JSON.stringify(n.payload));
    if (env.emailEnabled && prefs.emailImmediate && IMMEDIATE_EMAIL_TYPES.includes(input.type) && member.email) {
      const subject = describeNotification(n, actorName);
      const link = notificationLink(env.appUrl, n);
      const text = n.payload.text ? `\n\n“${n.payload.text}”` : '';
      batch.set(db.collection(COLLECTIONS.mail).doc(), {
        to: member.email,
        workspaceId: input.workspaceId,
        message: {
          subject,
          text: `${subject}.${text}\n\nOpen: ${link}`,
          html: `<p>${escapeHtml(subject)}.</p>${n.payload.text ? `<blockquote>${escapeHtml(String(n.payload.text))}</blockquote>` : ''}<p><a href="${escapeHtml(link)}">Open in Mustard Workspace</a></p>`,
        },
        createdAt: now,
      });
      n.emailedAt = now;
    }
    batch.set(db.collection(COLLECTIONS.notifications).doc(n.id), n);
    count++;
  }
  if (count) await batch.commit();
  return count;
}

// ---------------------------------------------------------------------------
// Activity (Updates feed) and audit log
// ---------------------------------------------------------------------------

/**
 * Record an entry in a page's Updates feed. `coalesceMs` merges repeated entries of the same
 * kind by the same person into one per window (used for content edits).
 */
export async function recordActivity(
  db: Firestore,
  input: { workspaceId: string; pageId: string; actorId: string; kind: ActivityKind; diff?: Record<string, unknown> | null; coalesceMs?: number }
): Promise<void> {
  const at = nowIso();
  const id = input.coalesceMs
    ? `${input.pageId}_${input.actorId.replace(/[^A-Za-z0-9_-]/g, '_')}_${input.kind}_${Math.floor(Date.now() / input.coalesceMs)}`
    : newId();
  const entry: Activity = { id, workspaceId: input.workspaceId, pageId: input.pageId, actorId: input.actorId, kind: input.kind, diff: input.diff ?? null, at };
  await db.collection(COLLECTIONS.activity).doc(id).set(JSON.parse(JSON.stringify(entry)));
}

export async function recordAudit(
  db: Firestore,
  input: { workspaceId: string; actorId: string; action: AuditAction; targetId?: string | null; targetTitle?: string | null; details?: Record<string, unknown> | null }
): Promise<void> {
  const entry: AuditEntry = {
    id: newId(),
    workspaceId: input.workspaceId,
    actorId: input.actorId,
    action: input.action,
    targetId: input.targetId ?? null,
    targetTitle: input.targetTitle ?? null,
    details: input.details ?? null,
    at: nowIso(),
  };
  await db.collection(COLLECTIONS.audit).doc(entry.id).set(JSON.parse(JSON.stringify(entry)));
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

export async function saveVersion(
  db: Firestore,
  bucket: WsBucket,
  input: { workspaceId: string; pageId: string; uid: string; state: Uint8Array; label?: string | null }
): Promise<PageVersion | null> {
  if (!input.state.byteLength) return null;
  const at = nowIso();
  const path = versionPath(input.pageId, at);
  await bucket.file(path).save(Buffer.from(input.state), { resumable: false, contentType: 'application/octet-stream', metadata: { cacheControl: 'private, no-store' } });
  const version: PageVersion = {
    id: newId(),
    workspaceId: input.workspaceId,
    pageId: input.pageId,
    storagePath: path,
    createdAt: at,
    createdBy: input.uid,
    label: input.label ?? null,
    sizeBytes: input.state.byteLength,
  };
  await db.collection(COLLECTIONS.versions).doc(version.id).set(version);
  await db.collection(COLLECTIONS.pages).doc(input.pageId).update({ lastVersionAt: at });
  return version;
}

/** True when the page is due an automatic version (none yet, or the last one is ≥ 10 min old). */
export function versionDue(page: Pick<Page, 'lastVersionAt'>, now = Date.now()): boolean {
  return !page.lastVersionAt || now - new Date(page.lastVersionAt).getTime() >= VERSION_INTERVAL_MS;
}
