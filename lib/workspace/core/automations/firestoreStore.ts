/**
 * Admin SDK implementation of AutomationStore. Framework-free (firebase-admin *types* only)
 * so the Next.js routes and the Cloud Functions bundle share it.
 */
import type { Firestore } from 'firebase-admin/firestore';
import { COLLECTIONS, DEFAULT_TIMEZONE, ydocSnapshotPath } from '../../shared/config';
import { newId } from '../../shared/ids';
import { computeAcl, flattenAcl, principalsFor } from '../../shared/permissions';
import { keyAfter, keyBetween, lastKey } from '../../shared/sortKey';
import type { Database, Page, PropertyValue, Workspace, WorkspaceMember } from '../../shared/types';
import { notify, type CoreEnv } from '../records';
import type { WsBucket } from '../snapshot';
import type { AutomationRunRecord, AutomationStore, CreateRowInput, MemberInfo, PagePatch, WriteMeta } from './store';
import { isAutomationActor } from './engine';

const SAFE_FIELD = /^[A-Za-z0-9_-]{1,128}$/;

/** Firestore rejects `undefined`; JSON round-trip drops it. */
const clean = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function createFirestoreAutomationStore(env: CoreEnv, opts: { bucket?: WsBucket | null } = {}): AutomationStore {
  const db: Firestore = env.db;
  const pages = () => db.collection(COLLECTIONS.pages);
  const tzCache = new Map<string, string>();

  const stamp = (meta: WriteMeta) => ({
    updatedAt: meta.now,
    updatedBy: meta.actor,
    lastEditedAt: meta.now,
    // A uid shows up in "Last edited by"; automation ids aren't people, so they leave it alone.
    ...(isAutomationActor(meta.actor) ? {} : { lastEditedBy: meta.actor }),
    automationDepth: meta.depth,
  });

  const copyContent = async (fromPageId: string, toPageId: string) => {
    if (!opts.bucket) return;
    try {
      await opts.bucket.file(ydocSnapshotPath(fromPageId)).copy(opts.bucket.file(ydocSnapshotPath(toPageId)));
    } catch {
      // No content yet (404) or a transient Storage problem: the row is still created.
    }
  };

  const allocateRow = async (database: Database, page: Page) => {
    const dbRef = db.collection(COLLECTIONS.databases).doc(database.id);
    await db.runTransaction(async (tx) => {
      const fresh = (await tx.get(dbRef)).data() as Database | undefined;
      const rowNumber = (fresh?.rowCounter || 0) + 1;
      page.rowNumber = rowNumber;
      tx.update(dbRef, { rowCounter: rowNumber, rowCount: (fresh?.rowCount || 0) + 1 });
      tx.set(pages().doc(page.id), clean(page));
    });
  };

  return {
    async getDatabase(databaseId) {
      if (!SAFE_FIELD.test(databaseId)) return null;
      const snap = await db.collection(COLLECTIONS.databases).doc(databaseId).get();
      return snap.exists ? ({ ...(snap.data() as Database), id: snap.id } as Database) : null;
    },

    async getPage(pageId) {
      if (!SAFE_FIELD.test(pageId)) return null;
      const snap = await pages().doc(pageId).get();
      return snap.exists ? ({ ...(snap.data() as Page), id: snap.id } as Page) : null;
    },

    async getPages(pageIds) {
      const ids = [...new Set(pageIds.filter((id) => SAFE_FIELD.test(id)))];
      const out: Page[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const snaps = await db.getAll(...ids.slice(i, i + 100).map((id) => pages().doc(id)));
        snaps.forEach((s) => s.exists && out.push({ ...(s.data() as Page), id: s.id }));
      }
      return out;
    },

    async listRows(databaseId, limit) {
      const snap = await pages().where('databaseId', '==', databaseId).where('deletedAt', '==', null).limit(limit).get();
      return snap.docs.map((d) => ({ ...(d.data() as Page), id: d.id })).filter((p) => !p.isTemplate);
    },

    async getMembers(workspaceId, uids) {
      const ids = [...new Set(uids.filter((u) => SAFE_FIELD.test(u)))];
      if (!ids.length) return [];
      const out: MemberInfo[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const snaps = await db.getAll(...ids.slice(i, i + 100).map((uid) => db.collection(COLLECTIONS.members).doc(`${workspaceId}_${uid}`)));
        for (const s of snaps) {
          if (!s.exists) continue;
          const m = s.data() as WorkspaceMember & { principals?: string[] };
          out.push({
            uid: m.uid,
            email: m.email || '',
            displayName: m.displayName || m.email || 'Someone',
            role: m.role,
            status: m.status,
            principals: m.principals?.length ? m.principals : principalsFor(m.uid, workspaceId, m.role, m.teamspaceIds || []),
          });
        }
      }
      return out;
    },

    async getWorkspaceTimezone(workspaceId) {
      if (!tzCache.has(workspaceId)) {
        const snap = await db.collection(COLLECTIONS.workspaces).doc(workspaceId).get();
        tzCache.set(workspaceId, (snap.data() as Workspace | undefined)?.settings?.timezone || DEFAULT_TIMEZONE);
      }
      return tzCache.get(workspaceId)!;
    },

    async updatePage(page: Page, patch: PagePatch, meta: WriteMeta) {
      const update: Record<string, unknown> = { ...stamp(meta) };
      if (patch.title !== undefined) update.title = patch.title;
      if (patch.archivedAt !== undefined) update.archivedAt = patch.archivedAt;
      for (const [id, value] of Object.entries(patch.properties || {})) {
        if (!SAFE_FIELD.test(id)) continue;
        update[`properties.${id}`] = value === undefined ? null : clean(value);
      }
      await pages().doc(page.id).update(update);
    },

    async createRow(input: CreateRowInput, meta: WriteMeta) {
      const { database, container } = input;
      let template: Page | null = null;
      if (input.templateId && SAFE_FIELD.test(input.templateId)) {
        const snap = await pages().doc(input.templateId).get();
        const t = snap.exists ? (snap.data() as Page) : null;
        if (t && t.isTemplate && t.databaseId === database.id && !t.deletedAt) template = { ...t, id: snap.id };
      }
      const keys = await pages().where('databaseId', '==', database.id).select('sortKey').get();
      const acl = computeAcl([], true, container.acl);
      const id = newId();
      const properties: Record<string, PropertyValue> = { ...(template?.properties || {}), ...input.properties };
      const page: Page = {
        id,
        workspaceId: database.workspaceId,
        teamspaceId: container.teamspaceId,
        parentType: 'database',
        parentId: database.id,
        ancestorIds: [...(container.ancestorIds || []), container.id],
        sortKey: keyAfter(lastKey(keys.docs.map((d) => d.data() as { sortKey: string }))),
        title: input.title || template?.title || '',
        icon: template?.icon ?? null,
        cover: template?.cover ?? null,
        databaseId: database.id,
        properties,
        computed: {},
        isDatabaseContainer: false,
        containedDatabaseId: null,
        ydocRef: id,
        plainTextPreview: template?.plainTextPreview || '',
        linkedPageIds: template?.linkedPageIds || [],
        mentionedUserIds: [],
        acl,
        ...flattenAcl(acl),
        explicitPermissions: [],
        inheritPermissions: true,
        publicShare: { enabled: false, allowDuplicate: false, indexable: false },
        locked: false,
        archivedAt: null,
        deletedAt: null,
        deletedWithId: null,
        templateOf: null,
        isTemplate: false,
        source: input.source,
        automationDepth: meta.depth,
        createdAt: meta.now,
        createdBy: meta.actor,
        updatedAt: meta.now,
        updatedBy: meta.actor,
        lastEditedAt: meta.now,
        lastEditedBy: meta.actor,
      };
      await allocateRow(database, page);
      if (template) await copyContent(template.id, id);
      return page;
    },

    async duplicateRow(source: Page, database: Database, container: Page, meta: WriteMeta) {
      const id = newId();
      const acl = source.inheritPermissions === false ? source.acl : computeAcl(source.explicitPermissions || [], true, container.acl);
      const copy: Page = {
        ...source,
        id,
        ydocRef: id,
        title: source.title ? `${source.title} (copy)` : '',
        sortKey: keyBetween(source.sortKey, null),
        acl,
        ...flattenAcl(acl),
        publicShare: { enabled: false, allowDuplicate: false, indexable: false },
        locked: false,
        archivedAt: null,
        source: { kind: 'automation', id: isAutomationActor(meta.actor) ? meta.actor.slice('automation:'.length) : null },
        automationDepth: meta.depth,
        createdAt: meta.now,
        createdBy: meta.actor,
        updatedAt: meta.now,
        updatedBy: meta.actor,
        lastEditedAt: meta.now,
        lastEditedBy: meta.actor,
        lastVersionAt: null,
      };
      await allocateRow(database, copy);
      await copyContent(source.id, id);
      return copy;
    },

    notify: (input) => notify(env, input),

    async saveRun(run: AutomationRunRecord) {
      await db.collection(COLLECTIONS.automationRuns).doc(run.id).set(clean(run));
    },

    async runExists(runId) {
      if (!SAFE_FIELD.test(runId)) return false;
      return (await db.collection(COLLECTIONS.automationRuns).doc(runId).get()).exists;
    },

    async recordResult(automationId, result) {
      const ref = db.collection(COLLECTIONS.automations).doc(automationId);
      await db
        .runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return;
          tx.update(ref, { runCount: ((snap.get('runCount') as number | undefined) || 0) + 1, lastRunAt: result.at, lastError: result.error });
        })
        .catch(() => undefined);
    },
  };
}
