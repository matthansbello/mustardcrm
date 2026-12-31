/**
 * CRM access for the workspace's `crm_link` routes, as pure functions over plain data so
 * they can be tested without Firestore. Mirrors the CRM's Firestore rules (ADR-021):
 *  - only active CRM team members see CRM data at all (workspace guests never do);
 *  - contacts are per-person: admins see all, anyone else only those whose `visibleTo`
 *    lists them;
 *  - companies and deals are visible to the whole CRM team.
 * Only whitelisted fields leave the server (CRM_FIELDS).
 */
import {
  CRM_FIELDS,
  CRM_LABEL_FIELD,
  crmRecordHref,
  type CrmCollection,
  type CrmFieldValue,
  type CrmRecordView,
} from '../../shared/crmLink';

export interface CrmViewer {
  uid: string;
  /** Workspace role; guests are never CRM members. */
  workspaceRole: 'owner' | 'admin' | 'member' | 'guest' | null;
  /** The caller's CRM user doc (organizations/{orgId}/users/{uid}), if any. */
  crmRole: string | null;
  crmStatus: string | null;
}

export type CrmDoc = Record<string, unknown>;

/** May this person see any CRM data? */
export function isCrmViewer(v: CrmViewer): boolean {
  return !!v.uid && v.workspaceRole !== null && v.workspaceRole !== 'guest' && v.crmStatus === 'active' && !!v.crmRole;
}

export function isCrmAdminViewer(v: CrmViewer): boolean {
  return isCrmViewer(v) && v.crmRole === 'admin';
}

/** May this person see this record? Same test as the CRM's rules and canSeeContact(). */
export function canViewCrmRecord(v: CrmViewer, collection: CrmCollection, data: CrmDoc): boolean {
  if (!isCrmViewer(v)) return false;
  if (collection !== 'contacts') return true;
  if (v.crmRole === 'admin') return true;
  return Array.isArray(data.visibleTo) && data.visibleTo.includes(v.uid);
}

const MAX_FIELD_TEXT = 300;

function cleanValue(value: unknown): CrmFieldValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value.trim() ? value.trim().slice(0, MAX_FIELD_TEXT) : null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    const items = value.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.slice(0, 60));
    return items.length ? items.slice(0, 20) : null;
  }
  // Timestamps and nested objects are never exposed (they aren't in the whitelist anyway).
  return null;
}

/** Whitelisted fields of a CRM document (nothing else, ever). */
export function projectCrmFields(collection: CrmCollection, data: CrmDoc): Record<string, CrmFieldValue> {
  const out: Record<string, CrmFieldValue> = {};
  for (const f of CRM_FIELDS[collection]) {
    if (collection === 'contacts' && f.key === 'name') {
      const name = [data.firstName, data.lastName].filter((s) => typeof s === 'string' && s.trim()).join(' ');
      out.name = cleanValue(name);
      continue;
    }
    out[f.key] = cleanValue(data[f.key]);
  }
  return out;
}

/** A readable label: the label field, falling back to email (contacts) or a generic name. */
export function crmLabelOf(collection: CrmCollection, fields: Record<string, CrmFieldValue>): string {
  const main = fields[CRM_LABEL_FIELD[collection]];
  if (typeof main === 'string' && main) return main;
  if (collection === 'contacts' && typeof fields.email === 'string' && fields.email) return fields.email;
  return collection === 'contacts' ? 'Unnamed contact' : collection === 'companies' ? 'Unnamed company' : 'Untitled deal';
}

/** The view of one record for this caller. `data` undefined: the document doesn't exist. */
export function viewCrmRecord(v: CrmViewer, collection: CrmCollection, id: string, data: CrmDoc | undefined): CrmRecordView {
  if (!isCrmViewer(v)) return { id, collection, status: 'restricted' };
  if (!data) {
    // A missing contact must look like a hidden one, or ids could be probed for existence.
    return collection === 'contacts' ? { id, collection, status: 'restricted' } : { id, collection, status: 'missing' };
  }
  if (!canViewCrmRecord(v, collection, data)) return { id, collection, status: 'restricted' };
  const fields = projectCrmFields(collection, data);
  const label = crmLabelOf(collection, fields);
  return { id, collection, status: 'ok', label, fields, href: crmRecordHref(collection, id, label) };
}

/** Views for a list of ids, in the order asked. */
export function resolveCrmRecords(v: CrmViewer, collection: CrmCollection, ids: string[], docs: Map<string, CrmDoc | undefined>): CrmRecordView[] {
  return ids.map((id) => viewCrmRecord(v, collection, id, docs.get(id)));
}

/** Searchable text of a record's whitelisted fields (lower-case). */
export function crmSearchText(collection: CrmCollection, data: CrmDoc): string {
  const f = projectCrmFields(collection, data);
  return Object.values(f)
    .map((x) => (Array.isArray(x) ? x.join(' ') : x === null ? '' : String(x)))
    .join(' ')
    .toLowerCase();
}

/**
 * Picker search over candidate documents: only records the caller can see, matching every
 * word of the query, label matches first. Returns at most `limit` views.
 */
export function searchCrmRecords(
  v: CrmViewer,
  collection: CrmCollection,
  candidates: { id: string; data: CrmDoc }[],
  query: string,
  limit = 20
): Extract<CrmRecordView, { status: 'ok' }>[] {
  if (!isCrmViewer(v)) return [];
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: { view: Extract<CrmRecordView, { status: 'ok' }>; score: number }[] = [];
  for (const c of candidates) {
    if (!canViewCrmRecord(v, collection, c.data)) continue;
    const text = crmSearchText(collection, c.data);
    if (!words.every((w) => text.includes(w))) continue;
    const view = viewCrmRecord(v, collection, c.id, c.data);
    if (view.status !== 'ok') continue;
    const label = view.label.toLowerCase();
    const score = !words.length ? 0 : label.startsWith(words.join(' ')) ? 0 : words.every((w) => label.includes(w)) ? 1 : 2;
    hits.push({ view, score });
  }
  return hits
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((h) => h.view);
}
