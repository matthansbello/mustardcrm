/**
 * Phase 3 Cloud Functions: work management (§8.1). Re-exported from ./index.ts.
 *
 * - wsOnRowWritten: keeps two-way relations in sync, derives the My Tasks fields
 *   (`computed.assigneeIds / dueAt / done`), caches formula values (`computed.formulas`,
 *   see ./formulas.ts) and keeps date-property reminders up to date.
 * - wsFireReminders: every minute, sends due reminders to the inbox.
 * - wsRunRecurrences: every 5 minutes, makes the next row from recurring row templates.
 *
 * Every write here is idempotent (checked against the current value first), so the trigger
 * a write sets off finds nothing left to do and stops.
 */
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getStorage } from 'firebase-admin/storage';
import { logger } from 'firebase-functions';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { createFirestoreAutomationStore } from '../../lib/workspace/core/automations/firestoreStore';
import { coreEnvFromProcess, notify } from '../../lib/workspace/core/records';
import { COLLECTIONS, DEFAULT_TIMEZONE } from '../../lib/workspace/shared/config';
import { calendarDay } from '../../lib/workspace/shared/query/dates';
import { nextReverseValue, planRelationSync, verifiedReverse, twoWayRelations } from '../../lib/workspace/shared/relationSync';
import type { Database, Page, PropertyValue, Reminder, Workspace } from '../../lib/workspace/shared/types';
import { deriveComputed, dueProperty, nextRecurrence, reminderId, reminderTargets } from '../../lib/workspace/shared/workItems';
import { formulaInputsChanged, hasFormulas } from '../../lib/workspace/shared/formula/apply';
import { firestoreFormulaSource, formulaUpdateFor } from './formulas';

const REGION = 'us-central1';
const db = (): Firestore => getFirestore();
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

const tzCache = new Map<string, { tz: string; at: number }>();
async function workspaceTimezone(firestore: Firestore, workspaceId: string): Promise<string> {
  const hit = tzCache.get(workspaceId);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.tz;
  const snap = await firestore.collection(COLLECTIONS.workspaces).doc(workspaceId).get();
  const tz = (snap.data() as Workspace | undefined)?.settings?.timezone || DEFAULT_TIMEZONE;
  tzCache.set(workspaceId, { tz, at: Date.now() });
  return tz;
}

async function loadDatabase(firestore: Firestore, id: string, cache: Map<string, Database | null>): Promise<Database | null> {
  if (!cache.has(id)) {
    const snap = SAFE_ID.test(id) ? await firestore.collection(COLLECTIONS.databases).doc(id).get() : null;
    cache.set(id, snap?.exists ? ({ ...(snap.data() as Database), id: snap.id } as Database) : null);
  }
  return cache.get(id) ?? null;
}

// ---------------------------------------------------------------------------
// Row writes
// ---------------------------------------------------------------------------

export const wsOnRowWritten = onDocumentWritten({ document: `${COLLECTIONS.pages}/{pageId}`, region: REGION }, async (event) => {
  const before = event.data?.before.exists ? (event.data.before.data() as Page) : null;
  const after = event.data?.after.exists ? (event.data.after.data() as Page) : null;
  const row = after ?? before;
  if (!row?.databaseId) return;
  const pageId = event.params.pageId;
  const firestore = db();
  const cache = new Map<string, Database | null>();
  const database = await loadDatabase(firestore, row.databaseId, cache);

  if (!after) {
    // Purged: unlink it everywhere and drop its reminders.
    if (database && !row.isTemplate) await syncRelations(firestore, database, before, null, 'system', cache);
    await deleteReminders(firestore, pageId, new Set());
    return;
  }
  if (!database) return;
  const actor = after.updatedBy || 'system';

  // Relation mirrors carry the automation depth along, so the loop guard still counts them.
  const depth = actor.startsWith('automation:') ? after.automationDepth ?? 0 : null;
  if (!after.isTemplate) await syncRelations(firestore, database, before?.isTemplate ? null : before, after, actor, cache, depth);

  // My Tasks fields (only the keys we own; formulas/rollups may live in `computed` too).
  const computed = deriveComputed(database, after);
  const current = after.computed ?? {};
  const update: Record<string, unknown> = {};
  if (JSON.stringify(current.assigneeIds ?? []) !== JSON.stringify(computed.assigneeIds)) update['computed.assigneeIds'] = computed.assigneeIds;
  if ((current.dueAt ?? null) !== computed.dueAt) update['computed.dueAt'] = computed.dueAt;
  if ((current.done ?? false) !== computed.done) update['computed.done'] = computed.done;

  // Formula values (Phase 4, ./formulas.ts): only when something a formula reads changed, so
  // this computed-only write doesn't set off another evaluation.
  const formulasPresent = hasFormulas(database.properties);
  if (formulaInputsChanged(before, after) || (formulasPresent && current.formulas === undefined) || (!formulasPresent && current.formulas !== undefined)) {
    try {
      Object.assign(update, await formulaUpdateFor(firestore, database, { ...after, id: pageId }, { source: firestoreFormulaSource(firestore, cache) }));
    } catch (err) {
      logger.error('formula evaluation failed', { pageId, databaseId: database.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
  if (Object.keys(update).length) await event.data!.after.ref.update(update);

  await syncReminders(firestore, database, before, after, computed.assigneeIds);
});

async function syncRelations(
  firestore: Firestore,
  database: Database,
  before: Page | null,
  after: Page | null,
  actor: string,
  cache: Map<string, Database | null>,
  depth: number | null = null
) {
  if (!twoWayRelations(database).length) return;
  const ops = planRelationSync(database, before, after);
  const rowId = (after ?? before)!.id;
  const now = new Date().toISOString();
  for (const op of ops) {
    const target = await loadDatabase(firestore, op.targetDatabaseId, cache);
    const relation = database.properties[Object.keys(database.properties).find((k) => {
      const p = database.properties[k];
      return p.type === 'relation' && p.reversePropertyId === op.reversePropertyId && p.targetDatabaseId === op.targetDatabaseId;
    }) ?? ''];
    if (!relation || relation.type !== 'relation') continue;
    const reverse = verifiedReverse(relation, database.id, target);
    if (!reverse) {
      logger.warn('relation pairing not mutual; skipped', { databaseId: database.id, propertyId: relation.id });
      continue;
    }
    const ids = [...op.add, ...op.remove].filter((id) => SAFE_ID.test(id));
    for (let i = 0; i < ids.length; i += 100) {
      const snaps = await firestore.getAll(...ids.slice(i, i + 100).map((id) => firestore.collection(COLLECTIONS.pages).doc(id)));
      const batch = firestore.batch();
      let writes = 0;
      for (const snap of snaps) {
        if (!snap.exists) continue;
        const page = snap.data() as Page;
        // Only rows of the paired database in the same workspace; never templates.
        if (page.databaseId !== op.targetDatabaseId || page.workspaceId !== database.workspaceId || page.isTemplate) continue;
        const mode = op.add.includes(snap.id) ? 'add' : 'remove';
        const next = nextReverseValue(page.properties?.[reverse.id], rowId, mode, reverse.limit);
        if (!next) continue;
        batch.update(snap.ref, { [`properties.${reverse.id}`]: next, updatedAt: now, updatedBy: actor, ...(depth !== null ? { automationDepth: depth } : {}) });
        writes++;
      }
      if (writes) await batch.commit();
    }
  }
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

/** Who a row's reminders go to: its people, else whoever created it. */
function reminderRecipients(page: Page, assigneeIds: string[]): string[] {
  return assigneeIds.length ? assigneeIds : page.createdBy ? [page.createdBy] : [];
}

async function syncReminders(firestore: Firestore, database: Database, before: Page | null, after: Page, assigneeIds: string[]) {
  const tz = await workspaceTimezone(firestore, after.workspaceId);
  const targets = reminderTargets(database, after, tz);
  const userIds = reminderRecipients(after, assigneeIds);
  // Skip the reminders query when nothing that affects reminders changed.
  if (before) {
    const prevTargets = reminderTargets(database, before, tz);
    const prevUsers = reminderRecipients(before, deriveComputed(database, before).assigneeIds);
    if (JSON.stringify([prevTargets, prevUsers]) === JSON.stringify([targets, userIds])) return;
  } else if (!targets.length) return;

  const col = firestore.collection(COLLECTIONS.reminders);
  const now = new Date().toISOString();
  const keep = new Set<string>();
  for (const t of targets) {
    const id = reminderId(after.id, t.propertyId);
    keep.add(id);
    const ref = col.doc(id);
    const snap = await ref.get();
    const prev = snap.exists ? (snap.data() as Reminder) : null;
    if (prev && prev.fireAt === t.fireAt && prev.label === t.label && JSON.stringify(prev.userIds) === JSON.stringify(userIds)) continue;
    const reminder: Reminder = {
      id,
      workspaceId: after.workspaceId,
      pageId: after.id,
      propertyId: t.propertyId,
      blockId: null,
      userIds,
      fireAt: t.fireAt,
      // A new time re-arms it; a recipient/label change keeps it fired.
      firedAt: prev && prev.fireAt === t.fireAt ? prev.firedAt : null,
      label: t.label,
      createdAt: prev?.createdAt ?? now,
      updatedAt: now,
    };
    await ref.set(reminder);
  }
  await deleteReminders(firestore, after.id, keep);
}

/** Delete a page's date-property reminders except those in `keep`. */
async function deleteReminders(firestore: Firestore, pageId: string, keep: Set<string>) {
  const snap = await firestore.collection(COLLECTIONS.reminders).where('pageId', '==', pageId).limit(100).get();
  const stale = snap.docs.filter((d) => d.get('propertyId') && !keep.has(d.id));
  if (!stale.length) return;
  const batch = firestore.batch();
  stale.forEach((d) => batch.delete(d.ref));
  await batch.commit();
}

export const wsFireReminders = onSchedule({ schedule: 'every 1 minutes', region: REGION, timeoutSeconds: 120 }, async () => {
  const firestore = db();
  const env = coreEnvFromProcess(firestore);
  const now = new Date().toISOString();
  const due = await firestore.collection(COLLECTIONS.reminders).where('firedAt', '==', null).where('fireAt', '<=', now).orderBy('fireAt').limit(300).get();
  let sent = 0;
  for (const doc of due.docs) {
    // Claim it first (the precondition stops an overlapping run from sending it twice).
    try {
      await doc.ref.update({ firedAt: now }, { lastUpdateTime: doc.updateTime });
    } catch {
      continue;
    }
    const r = doc.data() as Reminder;
    const pageSnap = await firestore.collection(COLLECTIONS.pages).doc(r.pageId).get();
    const page = pageSnap.exists ? (pageSnap.data() as Page) : null;
    if (!page || page.deletedAt || page.archivedAt) continue;
    // notify() skips anyone who is inactive, muted reminders or can't read the page.
    sent += await notify(env, {
      workspaceId: r.workspaceId,
      recipientIds: r.userIds,
      type: 'reminder',
      actorId: null,
      page,
      payload: { text: r.label, ...(r.propertyId ? { propertyId: r.propertyId } : {}), ...(r.blockId ? { blockId: r.blockId } : {}) },
    }).catch((err) => {
      logger.error('reminder notify failed', { reminderId: r.id, message: err instanceof Error ? err.message : String(err) });
      return 0;
    });
  }
  if (due.size) logger.info('reminders processed', { due: due.size, sent });
});

// ---------------------------------------------------------------------------
// Recurring row templates
// ---------------------------------------------------------------------------

export const wsRunRecurrences = onSchedule({ schedule: 'every 5 minutes', region: REGION, timeoutSeconds: 300 }, async () => {
  const firestore = db();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const store = createFirestoreAutomationStore(coreEnvFromProcess(firestore), { bucket: getStorage().bucket() });
  const due = await firestore
    .collection(COLLECTIONS.pages)
    .where('isTemplate', '==', true)
    .where('recurrence.enabled', '==', true)
    .where('recurrence.nextRunAt', '<=', now)
    .orderBy('recurrence.nextRunAt')
    .limit(50)
    .get();
  for (const doc of due.docs) {
    const template = { ...(doc.data() as Page), id: doc.id };
    const rule = template.recurrence;
    if (!rule || template.deletedAt || !template.databaseId) continue;
    const runDay = calendarDay(rule.nextRunAt || now, rule.timezone) ?? undefined;
    const nextRunAt = nextRecurrence(rule, nowMs, runDay);
    // Claim this run (advance nextRunAt) before creating the row.
    try {
      await doc.ref.update({ 'recurrence.lastRunAt': now, 'recurrence.nextRunAt': nextRunAt }, { lastUpdateTime: doc.updateTime });
    } catch {
      continue;
    }
    try {
      const dbSnap = await firestore.collection(COLLECTIONS.databases).doc(template.databaseId).get();
      const database = dbSnap.exists ? ({ ...(dbSnap.data() as Database), id: dbSnap.id } as Database) : null;
      if (!database) continue;
      const containerSnap = await firestore.collection(COLLECTIONS.pages).doc(database.containerPageId).get();
      const container = containerSnap.exists ? (containerSnap.data() as Page) : null;
      if (!container || container.deletedAt || container.archivedAt) continue;
      // The new row is due on the day it was made for, unless the template sets a date.
      const properties: Record<string, PropertyValue> = {};
      const due = dueProperty(database);
      if (due && runDay && !template.properties?.[due.id]) properties[due.id] = { start: runDay };
      await store.createRow(
        { database, container, title: template.title, properties, templateId: template.id, source: { kind: 'recurrence', id: template.id } },
        { actor: 'system', depth: 0, now }
      );
    } catch (err) {
      logger.error('recurring row failed', { templateId: template.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
});
