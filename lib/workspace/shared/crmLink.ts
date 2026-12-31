/**
 * `crm_link` property (notionprd.md §11): a database row links to records in the CRM.
 *
 * Pure module (browser, route handlers, functions). Rules that keep CRM data safe:
 *  - Only whitelisted collections and fields are ever exposed (CRM_FIELDS). Anything else
 *    in a property definition is ignored, never read.
 *  - A row stores CRM record ids only, never names or emails: people who can see the row
 *    may not be allowed to see the contact. Labels are resolved per viewer by the server
 *    (`/api/ws/crm/resolve`), which applies the CRM's own access rules.
 */

export const CRM_COLLECTIONS = ['contacts', 'companies', 'deals'] as const;
export type CrmCollection = (typeof CRM_COLLECTIONS)[number];

export type CrmFieldKind = 'text' | 'email' | 'phone' | 'url' | 'number' | 'currency' | 'date' | 'tags';

export interface CrmFieldDef {
  key: string;
  label: string;
  kind: CrmFieldKind;
}

/** The only fields the workspace may read from each CRM collection, in display order. */
export const CRM_FIELDS: Record<CrmCollection, readonly CrmFieldDef[]> = {
  contacts: [
    // `name` is derived from firstName + lastName (see projectCrmRecord in core/crm).
    { key: 'name', label: 'Name', kind: 'text' },
    { key: 'email', label: 'Email', kind: 'email' },
    { key: 'phone', label: 'Phone', kind: 'phone' },
    { key: 'title', label: 'Job title', kind: 'text' },
    { key: 'companyName', label: 'Company', kind: 'text' },
    { key: 'lifecycleStage', label: 'Lifecycle stage', kind: 'text' },
    { key: 'tags', label: 'Tags', kind: 'tags' },
  ],
  companies: [
    { key: 'name', label: 'Name', kind: 'text' },
    { key: 'domain', label: 'Domain', kind: 'url' },
    { key: 'industry', label: 'Industry', kind: 'text' },
    { key: 'size', label: 'Size', kind: 'text' },
  ],
  deals: [
    { key: 'title', label: 'Title', kind: 'text' },
    { key: 'stage', label: 'Stage', kind: 'text' },
    { key: 'value', label: 'Value', kind: 'currency' },
    { key: 'expectedCloseDate', label: 'Expected close', kind: 'date' },
  ],
};

/** The field used as a record's label (chip text, search, sorting). */
export const CRM_LABEL_FIELD: Record<CrmCollection, string> = { contacts: 'name', companies: 'name', deals: 'title' };

/** Fields shown on a chip next to the label when a property doesn't choose its own. */
export const DEFAULT_DISPLAY_FIELDS: Record<CrmCollection, string[]> = {
  contacts: ['email'],
  companies: ['domain'],
  deals: ['stage', 'value'],
};

export const CRM_COLLECTION_LABEL: Record<CrmCollection, { one: string; many: string }> = {
  contacts: { one: 'Contact', many: 'Contacts' },
  companies: { one: 'Company', many: 'Companies' },
  deals: { one: 'Deal', many: 'Deals' },
};

/** Most records one cell may link to, and ids per resolve request. */
export const MAX_CRM_LINKS = 25;
export const MAX_RESOLVE_IDS = 100;
/** Firestore document ids the CRM generates (auto ids) or imports (slug-like). */
const CRM_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isCrmCollection(v: unknown): v is CrmCollection {
  return typeof v === 'string' && (CRM_COLLECTIONS as readonly string[]).includes(v);
}

export function isCrmRecordId(v: unknown): v is string {
  return typeof v === 'string' && CRM_ID.test(v);
}

/** The property's collection, or null when it names something outside the whitelist. */
export function crmCollectionOf(prop: { crmCollection?: unknown }): CrmCollection | null {
  return isCrmCollection(prop.crmCollection) ? prop.crmCollection : null;
}

/** Whitelisted display fields for a collection, in the order chosen (unknown keys dropped). */
export function sanitizeDisplayFields(collection: CrmCollection, raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_DISPLAY_FIELDS[collection]];
  const allowed = new Set(CRM_FIELDS[collection].map((f) => f.key));
  const label = CRM_LABEL_FIELD[collection];
  return [...new Set(raw.filter((k): k is string => typeof k === 'string' && allowed.has(k) && k !== label))].slice(0, 4);
}

/** Display fields of a property (its own choice, or the collection's defaults). */
export function displayFieldsOf(prop: { crmCollection?: unknown; displayFields?: unknown }): string[] {
  const c = crmCollectionOf(prop);
  if (!c) return [];
  return prop.displayFields === undefined ? [...DEFAULT_DISPLAY_FIELDS[c]] : sanitizeDisplayFields(c, prop.displayFields);
}

/**
 * A stored crm_link value: unique, well-formed record ids, at most MAX_CRM_LINKS. Accepts a
 * single id or a comma-separated string (CSV import). Never keeps names or emails.
 */
export function sanitizeCrmLinkValue(raw: unknown): string[] {
  const items = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [];
  const ids = items.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(isCrmRecordId);
  return [...new Set(ids)].slice(0, MAX_CRM_LINKS);
}

export type CrmFieldValue = string | number | string[] | null;

/** What the server returns for one linked id, already filtered for the caller. */
export type CrmRecordView =
  | { id: string; collection: CrmCollection; status: 'ok'; label: string; fields: Record<string, CrmFieldValue>; href: string }
  /** The caller may not see it (or, for contacts, it may not exist: the two look the same). */
  | { id: string; collection: CrmCollection; status: 'restricted' }
  /** Deleted (only said for team-wide collections, where existence isn't private). */
  | { id: string; collection: CrmCollection; status: 'missing' };

export const RESTRICTED_LABEL = 'Restricted record';
export const MISSING_LABEL = 'Deleted record';

export function crmRecordLabel(r: CrmRecordView | undefined): string | undefined {
  if (!r) return undefined;
  if (r.status === 'ok') return r.label;
  return r.status === 'restricted' ? RESTRICTED_LABEL : MISSING_LABEL;
}

/**
 * Where a record opens in the CRM. The CRM has no per-record routes: contacts open their
 * detail panel from `/contacts?contact=`, companies are found by name (`/companies?q=`),
 * deals open the board.
 */
export function crmRecordHref(collection: CrmCollection, id: string, label?: string): string {
  if (collection === 'contacts') return `/contacts?contact=${encodeURIComponent(id)}`;
  if (collection === 'companies') return label ? `/companies?q=${encodeURIComponent(label)}` : '/companies';
  return '/deals';
}

/** A field value as display text ('' when empty). */
export function formatCrmField(def: CrmFieldDef | undefined, value: CrmFieldValue | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  if (Array.isArray(value)) return value.join(', ');
  if (def?.kind === 'currency' && typeof value === 'number') {
    try {
      // The CRM shows deal values in US dollars.
      return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(value);
    } catch {
      return String(value);
    }
  }
  if (def?.kind === 'text' && typeof value === 'string') return value.replace(/_/g, ' ');
  return String(value);
}

export function crmFieldDef(collection: CrmCollection, key: string): CrmFieldDef | undefined {
  return CRM_FIELDS[collection].find((f) => f.key === key);
}
