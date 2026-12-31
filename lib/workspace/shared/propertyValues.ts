/**
 * Coerce untrusted input (API bodies, CSV cells) into stored property values.
 */
import { propertyOptions, READONLY_PROPERTY_TYPES } from './properties';
import { sanitizeCrmLinkValue } from './crmLink';
import type { DateValue, FileValue, PropertyDef, PropertyValue, ReminderSpec } from './types';

const MAX_TEXT = 10_000;

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s ? s.slice(0, MAX_TEXT) : null;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

function isoDate(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  if (ISO_DATE.test(s)) return s;
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** One stored value for `prop`, or undefined when the input can't be used. */
export function sanitizeValue(prop: PropertyDef, raw: unknown): PropertyValue | undefined {
  if (raw === null) return null;
  switch (prop.type) {
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return str(raw);
    case 'number': {
      if (raw === '' || raw === undefined) return null;
      const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[,\s₦$£€%]/g, ''));
      return Number.isFinite(n) ? n : undefined;
    }
    case 'checkbox':
      if (typeof raw === 'boolean') return raw;
      return ['true', 'yes', '1', 'checked', 'x', '✓'].includes(String(raw).trim().toLowerCase());
    case 'select':
    case 'status': {
      const options = propertyOptions(prop);
      const s = str(raw);
      if (!s) return null;
      const match = options.find((o) => o.id === s) || options.find((o) => o.name.toLowerCase() === s.toLowerCase());
      return match ? match.id : undefined;
    }
    case 'multi_select': {
      const options = propertyOptions(prop);
      const items = Array.isArray(raw) ? raw : String(raw).split(',');
      const ids = items
        .map((item) => {
          const s = str(item);
          if (!s) return null;
          return (options.find((o) => o.id === s) || options.find((o) => o.name.toLowerCase() === s.toLowerCase()))?.id ?? null;
        })
        .filter((id): id is string => !!id);
      return [...new Set(ids)];
    }
    case 'crm_link':
      // Record ids only: never names or emails (see shared/crmLink.ts).
      return sanitizeCrmLinkValue(raw);
    case 'person':
    case 'relation': {
      const items = Array.isArray(raw) ? raw : [raw];
      return [...new Set(items.map(str).filter((s): s is string => !!s && /^[A-Za-z0-9_-]{1,128}$/.test(s)))];
    }
    case 'date': {
      if (typeof raw === 'object' && raw && 'start' in raw) {
        const { start, end, reminder } = raw as { start?: unknown; end?: unknown; reminder?: unknown };
        const s = isoDate(start);
        if (!s) return null;
        const value: DateValue = { start: s, end: isoDate(end) };
        const r = sanitizeReminder(reminder);
        if (r) value.reminder = r;
        return value;
      }
      const s = isoDate(raw);
      return s ? { start: s, end: null } : null;
    }
    case 'files': {
      if (!Array.isArray(raw)) return undefined;
      const files: FileValue[] = [];
      for (const f of raw.slice(0, 50)) {
        if (!f || typeof f !== 'object') continue;
        const { name, url, storagePath, size, contentType } = f as Record<string, unknown>;
        const u = str(url);
        if (!u || !/^https:\/\//.test(u)) continue;
        files.push({
          name: str(name) || 'File',
          url: u,
          ...(typeof storagePath === 'string' ? { storagePath } : {}),
          ...(typeof size === 'number' ? { size } : {}),
          ...(typeof contentType === 'string' ? { contentType } : {}),
        });
      }
      return files;
    }
    default:
      return undefined;
  }
}

/** Keep only known, editable properties with valid values. The title lives on page.title. */
export function sanitizeProperties(
  schema: Record<string, PropertyDef>,
  input: Record<string, unknown>
): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  for (const [id, raw] of Object.entries(input)) {
    const prop = schema[id];
    if (!prop || prop.type === 'title' || READONLY_PROPERTY_TYPES.has(prop.type)) continue;
    const value = sanitizeValue(prop, raw);
    if (value !== undefined) out[id] = value;
  }
  return out;
}

/** A date's reminder: whole minutes before (0 to 60 days) and an optional HH:mm for all-day dates. */
function sanitizeReminder(raw: unknown): ReminderSpec | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { minutesBefore, atTime } = raw as { minutesBefore?: unknown; atTime?: unknown };
  const m = Number(minutesBefore);
  if (!Number.isFinite(m)) return null;
  const spec: ReminderSpec = { minutesBefore: Math.max(0, Math.min(86_400, Math.round(m))) };
  if (typeof atTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(atTime)) spec.atTime = atTime;
  return spec;
}
