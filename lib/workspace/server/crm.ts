import 'server-only';
/**
 * Server side of the `crm_link` property: picker search and id → display-field resolution.
 * Reads CRM collections with the Admin SDK (read-only; nothing here writes to the CRM) and
 * filters every record through core/crm/access, which mirrors the CRM's own rules.
 */
import type { DocumentSnapshot } from 'firebase-admin/firestore';
import { resolveCrmRecords, searchCrmRecords, type CrmDoc, type CrmViewer } from '@/lib/workspace/core/crm/access';
import { CRM_FIELDS, MAX_RESOLVE_IDS, type CrmCollection, type CrmRecordView } from '@/lib/workspace/shared/crmLink';
import type { WsContext } from './context';

/** Newest records scanned per picker search (Firestore has no full-text search). */
export const CRM_SEARCH_SCAN = 500;

/** Raw fields read from CRM documents: the whitelist plus what access checks need. */
function selectFields(collection: CrmCollection): string[] {
  const keys = CRM_FIELDS[collection].map((f) => f.key).filter((k) => !(collection === 'contacts' && k === 'name'));
  if (collection === 'contacts') keys.push('firstName', 'lastName', 'visibleTo');
  return keys;
}

const crmRef = (ctx: WsContext, collection: CrmCollection) => ctx.db.collection('organizations').doc(ctx.workspaceId).collection(collection);

/** The caller as a CRM viewer: workspace role plus their CRM team record (the workspace id is the CRM org id). */
export async function crmViewer(ctx: WsContext): Promise<CrmViewer> {
  const base: CrmViewer = { uid: ctx.uid, workspaceRole: ctx.member?.role ?? null, crmRole: null, crmStatus: null };
  if (!ctx.member || ctx.member.role === 'guest') return base;
  const snap = await ctx.db.collection('organizations').doc(ctx.workspaceId).collection('users').doc(ctx.uid).get();
  if (!snap.exists) return base;
  return { ...base, crmRole: (snap.get('role') as string) || null, crmStatus: (snap.get('status') as string) || null };
}

export async function resolveCrm(ctx: WsContext, viewer: CrmViewer, collection: CrmCollection, ids: string[]): Promise<CrmRecordView[]> {
  const unique = [...new Set(ids)].slice(0, MAX_RESOLVE_IDS);
  const docs = new Map<string, CrmDoc | undefined>();
  // Guests and non-members get placeholders without a single CRM read.
  if (viewer.crmStatus === 'active' && viewer.workspaceRole !== 'guest' && unique.length) {
    const ref = crmRef(ctx, collection);
    const snaps: DocumentSnapshot[] = await ctx.db.getAll(...unique.map((id) => ref.doc(id)), { fieldMask: selectFields(collection) });
    for (const s of snaps) docs.set(s.id, s.exists ? (s.data() as CrmDoc) : undefined);
  }
  return resolveCrmRecords(viewer, collection, unique, docs);
}

export async function searchCrm(ctx: WsContext, viewer: CrmViewer, collection: CrmCollection, q: string, limit = 20) {
  let query = crmRef(ctx, collection).select(...selectFields(collection));
  // Non-admins may only list contacts shared with them (uses the CRM's visibleTo+createdAt index).
  if (collection === 'contacts' && viewer.crmRole !== 'admin') query = query.where('visibleTo', 'array-contains', viewer.uid);
  const snap = await query.orderBy('createdAt', 'desc').limit(CRM_SEARCH_SCAN).get();
  const candidates = snap.docs.map((d) => ({ id: d.id, data: d.data() as CrmDoc }));
  return { records: searchCrmRecords(viewer, collection, candidates, q, limit), scanned: candidates.length, truncated: candidates.length >= CRM_SEARCH_SCAN };
}
