import 'server-only';
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { DatabaseSchemaAction } from '@/lib/workspace/shared/databaseSchemas';
import { makeProperty } from '@/lib/workspace/shared/properties';
import type { Database, Page, PropertyDef } from '@/lib/workspace/shared/types';
import { HttpError, nowIso, type WsContext } from './context';
import { assertCanEdit, assertCanView } from './pages';

type RelationDef = PropertyDef & { type: 'relation' };

/** Most relation properties one database may hold (keeps the sync trigger's fan-out bounded). */
const MAX_RELATIONS = 30;

interface Loaded {
  database: Database;
  container: Page;
  ref: FirebaseFirestore.DocumentReference;
}

async function load(ctx: WsContext, tx: Transaction, databaseId: string): Promise<Loaded> {
  const ref = ctx.db.collection(COLLECTIONS.databases).doc(databaseId);
  const snap = await tx.get(ref);
  const database = snap.data() as Database | undefined;
  if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const containerSnap = await tx.get(ctx.db.collection(COLLECTIONS.pages).doc(database.containerPageId));
  const container = containerSnap.data() as Page | undefined;
  if (!container || container.deletedAt) throw new HttpError(404, 'Database not found.', 'not_found');
  return { database, container, ref };
}

function uniqueName(database: Database, wanted: string): string {
  const taken = new Set(Object.values(database.properties).map((p) => p.name.toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  for (let i = 2; i < 100; i++) if (!taken.has(`${wanted} ${i}`.toLowerCase())) return `${wanted} ${i}`;
  return `${wanted} ${Date.now()}`;
}

function relationCount(database: Database) {
  return Object.values(database.properties).filter((p) => p.type === 'relation').length;
}

function newRelation(database: Database, label: string, targetDatabaseId: string, limit?: number | null): RelationDef {
  const base = makeProperty('relation', uniqueName(database, label)) as RelationDef;
  return { ...base, targetDatabaseId, twoWay: false, ...(limit ? { limit } : {}) };
}

function stamp(ctx: WsContext) {
  return { updatedAt: nowIso(), updatedBy: ctx.uid };
}

/**
 * Pair `a` (in database A) with a new reverse property in database B (which may be A itself).
 * Mutates the property maps passed in; the caller writes them.
 */
function addReverse(a: RelationDef, aDb: Database, bProps: Record<string, PropertyDef>, bDb: Database, reverseName?: string): RelationDef {
  const reverse = newRelation({ ...bDb, properties: bProps }, reverseName || `Related to ${aDb.title || 'Untitled database'}`, aDb.id);
  reverse.twoWay = true;
  reverse.reversePropertyId = a.id;
  a.twoWay = true;
  a.reversePropertyId = reverse.id;
  bProps[reverse.id] = reverse;
  return reverse;
}

export async function databaseSchemaAction(ctx: WsContext, databaseId: string, input: DatabaseSchemaAction): Promise<{ ok: true; propertyId?: string }> {
  return ctx.db.runTransaction(async (tx) => {
    const self = await load(ctx, tx, databaseId);
    assertCanEdit(ctx, self.container);
    if (self.container.locked) throw new HttpError(423, 'This database is locked.', 'locked');

    switch (input.action) {
      case 'add_relation': {
        if (relationCount(self.database) >= MAX_RELATIONS) throw new HttpError(400, `A database can have at most ${MAX_RELATIONS} relations.`, 'limit');
        const sameDb = input.targetDatabaseId === databaseId;
        const target = sameDb ? self : await load(ctx, tx, input.targetDatabaseId);
        // Seeing the target is enough for a one-way relation; a two-way one edits its schema too.
        if (input.twoWay) assertCanEdit(ctx, target.container);
        else assertCanView(ctx, target.container);
        const selfProps = { ...self.database.properties };
        const relation = newRelation(self.database, input.name || target.database.title || 'Related', input.targetDatabaseId, input.limit);
        selfProps[relation.id] = relation;
        const selfOrder = [...self.database.propertyOrder, relation.id];
        if (input.twoWay) {
          if (sameDb) {
            const reverse = addReverse(relation, self.database, selfProps, self.database, input.reverseName);
            selfOrder.push(reverse.id);
          } else {
            if (relationCount(target.database) >= MAX_RELATIONS) throw new HttpError(400, `${target.database.title || 'That database'} already has ${MAX_RELATIONS} relations.`, 'limit');
            const targetProps = { ...target.database.properties };
            const reverse = addReverse(relation, self.database, targetProps, target.database, input.reverseName);
            tx.update(target.ref, { properties: targetProps, propertyOrder: [...target.database.propertyOrder, reverse.id], ...stamp(ctx) });
          }
        }
        tx.update(self.ref, { properties: selfProps, propertyOrder: selfOrder, ...stamp(ctx) });
        return { ok: true, propertyId: relation.id };
      }

      case 'update_relation': {
        const prop = self.database.properties[input.propertyId];
        if (!prop || prop.type !== 'relation') throw new HttpError(404, 'Relation not found.', 'not_found');
        const sameDb = prop.targetDatabaseId === databaseId;
        const target = sameDb ? self : await load(ctx, tx, prop.targetDatabaseId);
        const selfProps = { ...self.database.properties };
        const relation: RelationDef = { ...prop };
        if (input.limit !== undefined) {
          if (input.limit) relation.limit = input.limit;
          else delete relation.limit;
        }
        const targetProps = sameDb ? selfProps : { ...target.database.properties };
        let targetChanged = false;
        let selfOrder = self.database.propertyOrder;
        if (input.twoWay === true && !relation.twoWay) {
          assertCanEdit(ctx, target.container);
          const reverse = addReverse(relation, self.database, targetProps, target.database, input.reverseName);
          if (sameDb) selfOrder = [...selfOrder, reverse.id];
          else targetChanged = true;
        } else if (input.twoWay === false && relation.twoWay && relation.reversePropertyId) {
          // Turning two-way off keeps the reverse property as a plain one-way relation.
          const reverse = targetProps[relation.reversePropertyId];
          if (reverse?.type === 'relation') {
            assertCanEdit(ctx, target.container);
            targetProps[reverse.id] = oneWay(reverse);
            targetChanged = !sameDb;
          }
          relation.twoWay = false;
          delete relation.reversePropertyId;
        } else if (input.reverseName && relation.reversePropertyId) {
          const reverse = targetProps[relation.reversePropertyId];
          if (reverse) {
            assertCanEdit(ctx, target.container);
            targetProps[reverse.id] = { ...reverse, name: input.reverseName };
            targetChanged = !sameDb;
          }
        }
        selfProps[relation.id] = relation;
        if (targetChanged) tx.update(target.ref, { properties: targetProps, propertyOrder: withIds(target.database.propertyOrder, targetProps), ...stamp(ctx) });
        tx.update(self.ref, { properties: selfProps, propertyOrder: selfOrder, ...stamp(ctx) });
        return { ok: true, propertyId: relation.id };
      }

      case 'delete_property': {
        const prop = self.database.properties[input.propertyId];
        if (!prop) return { ok: true };
        if (prop.type === 'title') throw new HttpError(400, 'The title property cannot be deleted.', 'bad_request');
        const selfProps = { ...self.database.properties };
        delete selfProps[prop.id];
        const removed = new Set([prop.id]);
        const patch: Record<string, unknown> = {};
        if (prop.type === 'relation' && prop.twoWay && prop.reversePropertyId) {
          const sameDb = prop.targetDatabaseId === databaseId;
          const target = sameDb ? self : await load(ctx, tx, prop.targetDatabaseId).catch(() => null);
          if (target) {
            const targetProps = sameDb ? selfProps : { ...target.database.properties };
            const reverse = targetProps[prop.reversePropertyId];
            if (reverse?.type === 'relation' && reverse.reversePropertyId === prop.id) {
              // Deleting one side deletes the pair (Notion's behaviour) when the caller can edit
              // both; otherwise the other side stays as a one-way relation.
              let canEditTarget = true;
              try {
                assertCanEdit(ctx, target.container);
              } catch {
                canEditTarget = false;
              }
              if (canEditTarget) {
                delete targetProps[reverse.id];
                if (sameDb) removed.add(reverse.id);
              } else {
                targetProps[reverse.id] = oneWay(reverse);
              }
              if (!sameDb) {
                tx.update(target.ref, {
                  properties: targetProps,
                  propertyOrder: target.database.propertyOrder.filter((x) => x in targetProps),
                  ...(target.database.subItems && !(target.database.subItems.parentPropertyId in targetProps) ? { subItems: FieldValue.delete() } : {}),
                  ...stamp(ctx),
                });
              }
            }
          }
        }
        // Turning off sub-items / dependencies when one of their properties goes.
        const sub = self.database.subItems;
        if (sub && (removed.has(sub.parentPropertyId) || removed.has(sub.childrenPropertyId))) patch.subItems = FieldValue.delete();
        const dep = self.database.dependencies;
        if (dep && (removed.has(dep.blockedByPropertyId) || removed.has(dep.blockingPropertyId))) patch.dependencies = FieldValue.delete();
        tx.update(self.ref, {
          properties: selfProps,
          propertyOrder: self.database.propertyOrder.filter((x) => !removed.has(x)),
          ...patch,
          ...stamp(ctx),
        });
        return { ok: true };
      }

      case 'set_sub_items':
      case 'set_dependencies': {
        const isSub = input.action === 'set_sub_items';
        const current = isSub ? self.database.subItems : self.database.dependencies;
        const field = isSub ? 'subItems' : 'dependencies';
        if (!input.enabled) {
          // Properties stay (they may hold data); the feature stops using them.
          if (current) tx.update(self.ref, { [field]: FieldValue.delete(), ...stamp(ctx) });
          return { ok: true };
        }
        if (current) return { ok: true };
        if (relationCount(self.database) + 2 > MAX_RELATIONS) throw new HttpError(400, `A database can have at most ${MAX_RELATIONS} relations.`, 'limit');
        const props = { ...self.database.properties };
        const first = newRelation(self.database, isSub ? 'Parent item' : 'Blocked by', databaseId, isSub ? 1 : null);
        props[first.id] = first;
        const second = addReverse(first, self.database, props, self.database, isSub ? 'Sub-items' : 'Blocking');
        const value = isSub ? { parentPropertyId: first.id, childrenPropertyId: second.id } : { blockedByPropertyId: first.id, blockingPropertyId: second.id };
        tx.update(self.ref, { properties: props, propertyOrder: [...self.database.propertyOrder, first.id, second.id], [field]: value, ...stamp(ctx) });
        return { ok: true, propertyId: first.id };
      }
    }
  });
}

/** A relation without its pairing (Firestore can't store `undefined`, so drop the key). */
function oneWay(p: RelationDef): RelationDef {
  const { reversePropertyId: _drop, ...rest } = p;
  void _drop;
  return { ...rest, twoWay: false };
}

/** Keep the order list in step with the property map (adds new ids at the end, drops removed ones). */
function withIds(order: string[], props: Record<string, PropertyDef>): string[] {
  const kept = order.filter((x) => x in props);
  for (const key of Object.keys(props)) if (!kept.includes(key)) kept.push(key);
  return kept;
}
