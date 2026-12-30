/**
 * Form view: which properties can be questions, the field definitions a form renders, and
 * validation of submissions per property type. Shared by the in-app form, the public form
 * page and the server routes that create rows (the server always re-validates).
 */
import { optionsOf } from '../query/values';
import type { Database, DateValue, FileValue, FormField, FormViewConfig, PropertyDef, PropertyType, PropertyValue, SelectOption } from '../types';

export const MAX_TITLE = 2000;
export const MAX_TEXT = 10_000;
export const MAX_SHORT = 2048;
export const MAX_FILES = 20;
/** Body size cap for public submissions (bytes). */
export const MAX_SUBMISSION_BYTES = 64 * 1024;
/** Name of the hidden honeypot input on public forms. */
export const HONEYPOT_FIELD = 'website_url';

/** Types that can be questions on any form. */
const BASE_TYPES = new Set<PropertyType>(['title', 'text', 'number', 'select', 'multi_select', 'status', 'date', 'checkbox', 'url', 'email', 'phone']);
/** Only on internal (signed-in) forms. */
const INTERNAL_ONLY_TYPES = new Set<PropertyType>(['person', 'files']);

export type FormAudience = 'internal' | 'public';

/**
 * Whether a property can be a form question. Computed / read-only types (formula, rollup,
 * created_*, last_edited_*, unique_id, button) never can; relations and CRM links need a
 * picker the form doesn't have yet; person and files are internal-only.
 */
export function isFormEligible(prop: PropertyDef, audience: FormAudience = 'internal'): boolean {
  if (BASE_TYPES.has(prop.type)) return true;
  return audience === 'internal' && INTERNAL_ONLY_TYPES.has(prop.type);
}

export function formUnsupportedReason(prop: PropertyDef, audience: FormAudience): string | null {
  if (isFormEligible(prop, audience)) return null;
  if (INTERNAL_ONLY_TYPES.has(prop.type)) return prop.type === 'files' ? 'File uploads aren’t supported on public forms yet.' : 'People can only be picked on internal forms.';
  return 'This property type can’t be a form question.';
}

/** A question as a form renders it: the field settings plus what the input needs to know. */
export interface FormFieldDef {
  propertyId: string;
  type: PropertyType;
  label: string;
  description: string;
  required: boolean;
  options?: SelectOption[];
  includeTime?: boolean;
  allowMultiple?: boolean;
}

/** Default form settings for a database: every eligible property, title first and required. */
export function defaultFormConfig(database: Pick<Database, 'title' | 'properties' | 'propertyOrder' | 'titlePropertyId'>): FormViewConfig {
  const order = [database.titlePropertyId, ...database.propertyOrder.filter((id) => id !== database.titlePropertyId)];
  const fields: FormField[] = order
    .map((id) => database.properties[id])
    .filter((p): p is PropertyDef => !!p && isFormEligible(p, 'internal'))
    .map((p) => ({ propertyId: p.id, required: p.type === 'title' }));
  return {
    title: database.title || 'Untitled form',
    description: '',
    fields,
    isPublic: false,
    publicToken: null,
    submitMessage: 'Thanks! Your response has been recorded.',
    allowFileUploads: true,
  };
}

/** The questions a form shows to `audience`, skipping missing or ineligible properties. */
export function formFieldDefs(schema: Record<string, PropertyDef>, form: Pick<FormViewConfig, 'fields' | 'allowFileUploads'>, audience: FormAudience): FormFieldDef[] {
  const out: FormFieldDef[] = [];
  const seen = new Set<string>();
  for (const f of form.fields ?? []) {
    const prop = schema[f.propertyId];
    if (!prop || seen.has(prop.id) || !isFormEligible(prop, audience)) continue;
    if (prop.type === 'files' && !form.allowFileUploads) continue;
    seen.add(prop.id);
    out.push({
      propertyId: prop.id,
      type: prop.type,
      label: (f.label || '').trim() || prop.name,
      description: (f.description || '').trim(),
      required: !!f.required,
      ...(prop.type === 'select' || prop.type === 'multi_select' || prop.type === 'status' ? { options: optionsOf(prop).map((o) => ({ id: o.id, name: o.name, color: o.color })) } : {}),
      ...(prop.type === 'date' ? { includeTime: !!prop.includeTime } : {}),
      ...(prop.type === 'person' ? { allowMultiple: prop.allowMultiple !== false } : {}),
    });
  }
  return out;
}

/** What the public form route returns: only what the page needs to render. */
export interface PublicFormDefinition {
  title: string;
  description: string;
  submitMessage: string;
  databaseTitle: string;
  fields: FormFieldDef[];
  /** True when the form has files questions that public visitors can't answer. */
  hasHiddenFileFields: boolean;
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE = /^\+?[\d\s().-]{5,32}$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function isRealDay(s: string): boolean {
  const [y, m, d] = s.slice(0, 10).split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Normalise a URL answer (adds https:// when no scheme); null when not a web URL. */
export function normaliseUrl(input: string): string | null {
  const s = input.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (!u.hostname.includes('.') && u.hostname !== 'localhost') return null;
    return withScheme;
  } catch {
    return null;
  }
}

export interface ValidationContext {
  audience: FormAudience;
  /** uids that may be picked in person questions (active members). */
  memberIds?: ReadonlySet<string>;
}

type FieldResult = { ok: true; value: PropertyValue | undefined } | { ok: false; error: string };

const isBlank = (raw: unknown) =>
  raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '') || (Array.isArray(raw) && raw.length === 0);

/** Validate one answer. `value: undefined` means "not answered" (nothing is stored). */
export function validateField(field: FormFieldDef, raw: unknown, vctx: ValidationContext): FieldResult {
  const fail = (error: string): FieldResult => ({ ok: false, error });
  const required = field.required;
  if (field.type === 'checkbox') {
    if (raw !== undefined && raw !== null && typeof raw !== 'boolean') return fail('Invalid answer.');
    if (required && raw !== true) return fail('This box must be ticked.');
    return { ok: true, value: raw === true };
  }
  if (isBlank(raw)) return required ? fail('This question is required.') : { ok: true, value: undefined };

  switch (field.type) {
    case 'title':
    case 'text': {
      if (typeof raw !== 'string') return fail('Enter text.');
      const max = field.type === 'title' ? MAX_TITLE : MAX_TEXT;
      if (raw.length > max) return fail(`Keep it under ${max.toLocaleString('en-US')} characters.`);
      return { ok: true, value: raw.trim() };
    }
    case 'email': {
      if (typeof raw !== 'string' || raw.length > 320 || !EMAIL.test(raw.trim())) return fail('Enter a valid email address.');
      return { ok: true, value: raw.trim() };
    }
    case 'url': {
      const url = typeof raw === 'string' && raw.length <= MAX_SHORT ? normaliseUrl(raw) : null;
      return url ? { ok: true, value: url } : fail('Enter a valid web address.');
    }
    case 'phone': {
      const s = typeof raw === 'string' ? raw.trim() : '';
      const digits = s.replace(/\D/g, '').length;
      if (!PHONE.test(s) || digits < 5 || digits > 20) return fail('Enter a valid phone number.');
      return { ok: true, value: s };
    }
    case 'number': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw.trim()) : NaN;
      if (!Number.isFinite(n) || Math.abs(n) > 1e15) return fail('Enter a number.');
      return { ok: true, value: n };
    }
    case 'date': {
      if (typeof raw !== 'string') return fail('Enter a date.');
      const s = raw.trim();
      const ok = (DATE_ONLY.test(s) || (field.includeTime && DATE_TIME.test(s))) && isRealDay(s) && !Number.isNaN(Date.parse(s));
      if (!ok) return fail('Enter a valid date.');
      const value: DateValue = { start: s, end: null };
      return { ok: true, value };
    }
    case 'select':
    case 'status': {
      if (typeof raw !== 'string' || !field.options?.some((o) => o.id === raw)) return fail('Choose one of the options.');
      return { ok: true, value: raw };
    }
    case 'multi_select': {
      if (!Array.isArray(raw) || raw.length > 200) return fail('Choose from the options.');
      const ids = [...new Set(raw)];
      if (!ids.every((id) => typeof id === 'string' && field.options?.some((o) => o.id === id))) return fail('Choose from the options.');
      return { ok: true, value: ids as string[] };
    }
    case 'person': {
      if (vctx.audience !== 'internal') return fail('This question isn’t available.');
      if (!Array.isArray(raw) || raw.length > 50) return fail('Choose people from the workspace.');
      const ids = [...new Set(raw)];
      if (!ids.every((id) => typeof id === 'string' && (!vctx.memberIds || vctx.memberIds.has(id)))) return fail('Choose people from the workspace.');
      if (field.allowMultiple === false && ids.length > 1) return fail('Choose one person.');
      return { ok: true, value: ids as string[] };
    }
    case 'files': {
      if (vctx.audience !== 'internal') return fail('File uploads aren’t available on this form.');
      if (!Array.isArray(raw) || raw.length > MAX_FILES) return fail(`Attach up to ${MAX_FILES} files.`);
      const files: FileValue[] = [];
      for (const f of raw) {
        if (!f || typeof f !== 'object') return fail('Invalid file.');
        const { name, url, storagePath, size, contentType } = f as Record<string, unknown>;
        if (typeof url !== 'string' || !/^https:\/\//.test(url) || url.length > MAX_SHORT) return fail('Invalid file.');
        files.push({
          name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 200) : 'File',
          url,
          ...(typeof storagePath === 'string' ? { storagePath: storagePath.slice(0, 500) } : {}),
          ...(typeof size === 'number' && Number.isFinite(size) ? { size } : {}),
          ...(typeof contentType === 'string' ? { contentType: contentType.slice(0, 200) } : {}),
        });
      }
      return { ok: true, value: files };
    }
    default:
      return fail('This question isn’t available.');
  }
}

export type SubmissionResult =
  | { ok: true; title: string; properties: Record<string, PropertyValue> }
  | { ok: false; errors: Record<string, string>; message: string };

/**
 * Validate a whole submission. Unknown keys (not questions on this form) are rejected, so a
 * caller can't write properties the form doesn't ask for. The title answer goes to `title`.
 */
export function validateSubmission(fields: FormFieldDef[], answers: unknown, vctx: ValidationContext): SubmissionResult {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return { ok: false, errors: {}, message: 'Invalid submission.' };
  const input = answers as Record<string, unknown>;
  const byId = new Map(fields.map((f) => [f.propertyId, f] as const));
  const unknown = Object.keys(input).filter((k) => !byId.has(k));
  if (unknown.length) return { ok: false, errors: {}, message: 'The form has changed. Reload the page and try again.' };

  const errors: Record<string, string> = {};
  const properties: Record<string, PropertyValue> = {};
  let title = '';
  for (const field of fields) {
    const r = validateField(field, input[field.propertyId], vctx);
    if (!r.ok) {
      errors[field.propertyId] = r.error;
      continue;
    }
    if (r.value === undefined) continue;
    if (field.type === 'title') title = String(r.value);
    else properties[field.propertyId] = r.value;
  }
  if (Object.keys(errors).length) return { ok: false, errors, message: 'Please fix the highlighted answers.' };
  return { ok: true, title, properties };
}
