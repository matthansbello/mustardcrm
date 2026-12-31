/**
 * Mustard Workspace Cloud Functions — codebase "workspace" (notionprd.md §1, ground rule 4).
 * Deployed separately from the CRM's "default" codebase:
 *   firebase deploy --only functions:workspace
 *
 * Bundled with esbuild (build.mjs) so it shares lib/workspace/{shared,core} with the
 * Next.js app and the collab server: one implementation of notifications, activity and purge.
 */
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onDocumentUpdated, onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { purgePageTree } from '../../lib/workspace/core/purge';
import { coreEnvFromProcess, notify, recordActivity } from '../../lib/workspace/core/records';
import { APP_NAME, COLLECTIONS, DEFAULT_TIMEZONE, TRASH_RETENTION_DAYS, VERSION_RETENTION_DAYS } from '../../lib/workspace/shared/config';
import { describeNotification, notificationLink } from '../../lib/workspace/shared/notifications';
import { principalsFor, workspaceRoleFromCrm } from '../../lib/workspace/shared/permissions';
import { diffProperties } from '../../lib/workspace/shared/propertyDiff';
import { DEFAULT_NOTIFICATION_PREFS, type Database, type Page, type PageVersion, type WorkspaceMember, type WsNotification } from '../../lib/workspace/shared/types';

if (!getApps().length) initializeApp();

const REGION = 'us-central1';
/** firebase-admin is resolved from this package at runtime; the shared code only uses its types. */
const db = (): Firestore => getFirestore();
const bucket = () => getStorage().bucket();
const memberId = (workspaceId: string, uid: string) => `${workspaceId}_${uid}`;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// ---------------------------------------------------------------------------
// CRM team changes → workspace membership
// ---------------------------------------------------------------------------

/**
 * The CRM team is the source of truth for non-guest workspace members (the workspace id is
 * the CRM organization id). Deactivating or removing someone in the CRM suspends their
 * workspace membership at once, which the Firestore and Storage rules read, and ends their
 * sessions; a CRM role change updates their workspace role. Re-activation happens at their
 * next sign-in (/api/ws/bootstrap). This only reads the CRM document; it never writes it.
 */
export const wsOnCrmUserWritten = onDocumentWritten({ document: 'organizations/{orgId}/users/{uid}', region: REGION }, async (event) => {
  const { orgId, uid } = event.params;
  const ref = db().collection(COLLECTIONS.members).doc(memberId(orgId, uid));
  const snap = await ref.get();
  if (!snap.exists) return;
  const member = snap.data() as WorkspaceMember;
  if (member.role === 'guest') return;

  const before = event.data?.before.data();
  const after = event.data?.after.data();
  const now = new Date().toISOString();
  if (!after || after.status !== 'active') {
    if (member.status !== 'suspended') await ref.set({ status: 'suspended', updatedAt: now, updatedBy: 'system' }, { merge: true });
    if (before?.status === 'active') {
      await getAuth().revokeRefreshTokens(uid).catch((err) => logger.warn('revokeRefreshTokens failed', { uid, message: err instanceof Error ? err.message : String(err) }));
    }
    logger.info('Workspace member suspended after CRM change', { orgId, uid });
    return;
  }
  if (member.role !== 'owner') {
    const role = workspaceRoleFromCrm(after.role);
    if (role !== member.role) {
      await ref.set({ role, principals: principalsFor(uid, orgId, role, member.teamspaceIds || []), updatedAt: now, updatedBy: 'system' }, { merge: true });
    }
  }
});

// ---------------------------------------------------------------------------
// Page changes → Updates feed + "assigned" notifications
// ---------------------------------------------------------------------------

/**
 * Title and property edits are plain client writes (firestore.rules allow them), so the
 * server learns about them here: renames and property changes go into the page's Updates
 * feed, and people newly added to a person property are notified.
 */
export const wsOnPageUpdated = onDocumentUpdated({ document: `${COLLECTIONS.pages}/{pageId}`, region: REGION }, async (event) => {
  const before = event.data?.before.data() as Page | undefined;
  const after = event.data?.after.data() as Page | undefined;
  if (!before || !after || after.deletedAt) return;
  const actorId = after.updatedBy || after.lastEditedBy || 'system';
  const firestore = db();

  if (before.title !== after.title) {
    // One entry per person per 10 minutes, keeping the title the burst started from.
    const id = `${after.id}_${actorId.replace(/[^A-Za-z0-9_-]/g, '_')}_renamed_${Math.floor(Date.now() / 600_000)}`;
    const prev = await firestore.collection(COLLECTIONS.activity).doc(id).get();
    const from = prev.exists ? ((prev.get('diff.title.from') as string | undefined) ?? before.title) : before.title;
    if (from !== after.title) {
      await recordActivity(firestore, { workspaceId: after.workspaceId, pageId: after.id, actorId, kind: 'renamed', diff: { title: { from, to: after.title } }, coalesceMs: 600_000 });
    }
  }

  if (!after.databaseId || JSON.stringify(before.properties ?? {}) === JSON.stringify(after.properties ?? {})) return;
  const dbSnap = await firestore.collection(COLLECTIONS.databases).doc(after.databaseId).get();
  if (!dbSnap.exists) return;
  const database = dbSnap.data() as Database;

  // Names for person values (only the people involved are read).
  const uids = new Set<string>();
  for (const id of Object.keys(database.properties)) {
    if (database.properties[id]?.type !== 'person') continue;
    for (const v of [before.properties?.[id], after.properties?.[id]]) if (Array.isArray(v)) v.forEach((u) => typeof u === 'string' && uids.add(u));
  }
  const names = new Map<string, string>();
  if (uids.size) {
    const refs = [...uids].slice(0, 100).map((u) => firestore.collection(COLLECTIONS.members).doc(memberId(after.workspaceId, u)));
    (await firestore.getAll(...refs)).forEach((s) => s.exists && names.set(String(s.get('uid')), String(s.get('displayName') || s.get('email') || 'Someone')));
  }

  const changes = diffProperties(database, before.properties, after.properties, (u) => names.get(u) || 'Former member').slice(0, 10);
  for (const c of changes) {
    await recordActivity(firestore, {
      workspaceId: after.workspaceId,
      pageId: after.id,
      actorId,
      kind: 'property_changed',
      diff: { propertyId: c.propertyId, name: c.name, from: c.from || null, to: c.to || null },
    });
    if (c.addedPeople.length) {
      await notify(coreEnvFromProcess(firestore), {
        workspaceId: after.workspaceId,
        recipientIds: c.addedPeople,
        type: 'assigned',
        actorId,
        page: after,
        payload: { text: c.name, propertyId: c.propertyId },
      });
    }
  }
});

// ---------------------------------------------------------------------------
// Hourly email digest
// ---------------------------------------------------------------------------

/**
 * Hourly: one email per person listing unread notifications that weren't emailed right away
 * (comments, replies, shares…). Off unless WS_EMAIL_ENABLED=true; mail goes to ws_mail for the
 * "Trigger Email from Firestore" extension. Every processed notification gets `emailedAt`.
 */
export const wsEmailDigest = onSchedule({ schedule: 'every 60 minutes', timeZone: DEFAULT_TIMEZONE, region: REGION, timeoutSeconds: 300 }, async () => {
  const env = coreEnvFromProcess(db());
  if (!env.emailEnabled) {
    logger.info('wsEmailDigest skipped: WS_EMAIL_ENABLED is not true');
    return;
  }
  const firestore = db();
  const now = new Date().toISOString();
  // Leave a few minutes for people to see it in the app first.
  const settle = new Date(Date.now() - 5 * 60_000).toISOString();
  const snap = await firestore
    .collection(COLLECTIONS.notifications)
    .where('emailedAt', '==', null)
    .where('createdAt', '<', settle)
    .orderBy('createdAt')
    .limit(2000)
    .get();
  if (snap.empty) return;

  const groups = new Map<string, WsNotification[]>();
  snap.docs.forEach((d) => {
    const n = { ...(d.data() as WsNotification), id: d.id };
    const key = memberId(n.workspaceId, n.recipientId);
    groups.set(key, [...(groups.get(key) || []), n]);
  });

  const memberCache = new Map<string, WorkspaceMember | null>();
  const getMember = async (workspaceId: string, uid: string) => {
    const key = memberId(workspaceId, uid);
    if (!memberCache.has(key)) {
      const s = await firestore.collection(COLLECTIONS.members).doc(key).get();
      memberCache.set(key, s.exists ? (s.data() as WorkspaceMember) : null);
    }
    return memberCache.get(key) ?? null;
  };

  let emails = 0;
  for (const [, list] of groups) {
    const { workspaceId, recipientId } = list[0];
    const member = await getMember(workspaceId, recipientId);
    const prefs = { ...DEFAULT_NOTIFICATION_PREFS, ...(member?.notificationPrefs || {}) };
    const pending = list.filter((n) => !n.readAt && !n.archivedAt);
    const batch = firestore.batch();
    if (member && member.status === 'active' && member.email && prefs.emailDigest && pending.length) {
      const lines = await Promise.all(
        pending.slice(0, 25).map(async (n) => {
          const actor = n.actorId ? await getMember(workspaceId, n.actorId) : null;
          return { text: describeNotification(n, actor?.displayName || 'Someone'), link: notificationLink(env.appUrl, n), quote: n.payload.text ? String(n.payload.text) : '' };
        })
      );
      const subject = `${pending.length} update${pending.length === 1 ? '' : 's'} in ${APP_NAME}`;
      const more = pending.length > lines.length ? `\n…and ${pending.length - lines.length} more in your inbox.` : '';
      batch.set(firestore.collection(COLLECTIONS.mail).doc(), {
        to: member.email,
        workspaceId,
        message: {
          subject,
          text: lines.map((l) => `• ${l.text}${l.quote ? ` — “${l.quote}”` : ''}\n  ${l.link}`).join('\n') + more,
          html:
            `<p>${escapeHtml(subject)}:</p><ul>` +
            lines.map((l) => `<li><a href="${escapeHtml(l.link)}">${escapeHtml(l.text)}</a>${l.quote ? `<br><span style="color:#6b7283">${escapeHtml(l.quote)}</span>` : ''}</li>`).join('') +
            `</ul>${more ? `<p>${escapeHtml(more.trim())}</p>` : ''}<p style="color:#6b7283;font-size:12px">Change how often you get these in Settings → My notifications.</p>`,
        },
        createdAt: now,
      });
      emails++;
    }
    list.forEach((n) => batch.update(firestore.collection(COLLECTIONS.notifications).doc(n.id), { emailedAt: now }));
    await batch.commit();
  }
  logger.info('wsEmailDigest finished', { notifications: snap.size, recipients: groups.size, emails });
});

// ---------------------------------------------------------------------------
// Daily version thinning
// ---------------------------------------------------------------------------

/**
 * Daily: versions are kept in full for VERSION_RETENTION_DAYS; older ones are thinned to the
 * first version of each day per page. Named versions are always kept.
 */
export const wsThinVersions = onSchedule({ schedule: 'every day 04:00', timeZone: DEFAULT_TIMEZONE, region: REGION, timeoutSeconds: 540, memory: '512MiB' }, async () => {
  const firestore = db();
  const files = bucket();
  const cutoff = new Date(Date.now() - VERSION_RETENTION_DAYS * 86_400_000).toISOString();
  const kept = new Set<string>();
  let removed = 0;
  let last: FirebaseFirestore.QueryDocumentSnapshot | null = null;

  for (let round = 0; round < 20 && removed < 5000; round++) {
    let q = firestore.collection(COLLECTIONS.versions).where('createdAt', '<', cutoff).orderBy('createdAt').limit(500);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    last = snap.docs[snap.docs.length - 1];
    const batch = firestore.batch();
    const paths: string[] = [];
    for (const d of snap.docs) {
      const v = d.data() as PageVersion;
      const key = `${v.pageId}|${v.createdAt.slice(0, 10)}`;
      if (v.label || !kept.has(key)) {
        kept.add(key);
        continue;
      }
      batch.delete(d.ref);
      paths.push(v.storagePath);
      removed++;
    }
    await batch.commit();
    await Promise.all(paths.map((p) => files.file(p).delete({ ignoreNotFound: true }).catch(() => undefined)));
  }
  logger.info('wsThinVersions finished', { removed, cutoff });
});

// ---------------------------------------------------------------------------
// Daily trash purge
// ---------------------------------------------------------------------------

interface TrashedPage {
  id: string;
  workspaceId: string;
  deletedAt: string | null;
  deletedWithId?: string | null;
}

/**
 * Daily: permanently delete pages that have been in the trash for TRASH_RETENTION_DAYS.
 * Each deletion "root" (the page a user trashed) is purged with its subtree, hosted
 * databases, views, comments, versions, Yjs snapshots and uploads (lib/workspace/core/purge.ts,
 * the same code as "Delete forever").
 */
export const wsPurgeTrash = onSchedule(
  { schedule: 'every day 03:00', timeZone: DEFAULT_TIMEZONE, region: REGION, timeoutSeconds: 540, memory: '512MiB' },
  async () => {
    const firestore = db();
    const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 86_400_000).toISOString();
    let purged = 0;
    let roots = 0;

    // Pages are visited 200 at a time; purged ones disappear from the next query.
    for (let round = 0; round < 50; round++) {
      const snap = await firestore.collection(COLLECTIONS.pages).where('deletedAt', '<', cutoff).orderBy('deletedAt').limit(200).get();
      if (snap.empty) break;
      const batch = snap.docs.map((d) => ({ ...(d.data() as TrashedPage), id: d.id }));
      const ids = new Set(batch.map((p) => p.id));
      let progressed = false;
      for (const page of batch) {
        // A descendant goes with its root, unless the root is gone or no longer trashed.
        if (page.deletedWithId && page.deletedWithId !== page.id) {
          if (ids.has(page.deletedWithId)) continue;
          const root = await firestore.collection(COLLECTIONS.pages).doc(page.deletedWithId).get();
          if (root.exists && root.get('deletedAt')) continue;
        }
        purged += await purgePageTree(firestore, bucket(), page);
        roots++;
        progressed = true;
      }
      if (!progressed) break;
    }
    logger.info('wsPurgeTrash finished', { roots, purged, cutoff });
  }
);

// ---------------------------------------------------------------------------
// Phase 3 (each area keeps its functions in its own file)
// ---------------------------------------------------------------------------
export * from './workManagement';
export * from './automations';
export * from './google';
export * from './ai';
export * from './aiIndex';
export * from './formulas';
