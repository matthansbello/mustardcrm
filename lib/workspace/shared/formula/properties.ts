/**
 * Reading stored row values as formula values (non-computed properties).
 *
 * - title/text/url/email/phone/crm_link → text ('' when empty)
 * - select/status → option name ('' when empty or the option was deleted)
 * - multi_select → list of option names; files → list of file names
 * - number/unique_id → number or empty
 * - checkbox → boolean
 * - date/created_time/last_edited_time → date (a plain `YYYY-MM-DD` is midnight in the
 *   formula time zone; a local date-time uses the property's own time zone when set)
 * - person → list of people; created_by/last_edited_by → person
 * - relation → list of pages
 */
import type { PropertyDef } from '../types';
import { hasTime, toInstant } from '../query/dates';
import { asDateEnd, asDateStart, asFiles, asNumber, asString, asStringArray, findOption, getRowValue, knownOptionIds } from '../query/values';
import { checkList } from './runtime';
import { makeDate, page, person, type FormulaValue } from './values';

function readDate(text: string, zone: string, tz: string): number | null {
  return toInstant(text, hasTime(text) ? zone : tz);
}

export function readStoredProperty(prop: PropertyDef, row: Parameters<typeof getRowValue>[0], tz: string): FormulaValue {
  const raw = getRowValue(row, prop);
  switch (prop.type) {
    case 'title':
    case 'text':
    case 'url':
    case 'email':
    case 'phone':
      return asString(raw) ?? '';
    case 'crm_link':
      return Array.isArray(raw) ? asStringArray(raw).join(', ') : asString(raw) ?? '';
    case 'number':
    case 'unique_id':
      return asNumber(raw);
    case 'select':
    case 'status': {
      const [id] = knownOptionIds(raw, prop);
      return id ? findOption(prop, id)?.name ?? '' : '';
    }
    case 'multi_select':
      return checkList(knownOptionIds(raw, prop).map((id) => findOption(prop, id)?.name ?? id));
    case 'checkbox':
      return raw === true;
    case 'date':
    case 'created_time':
    case 'last_edited_time': {
      const startText = asDateStart(raw);
      if (!startText) return null;
      const zone = prop.type === 'date' && prop.timezone ? prop.timezone : tz;
      const start = readDate(startText, zone, tz);
      if (start === null) return null;
      const endText = asDateEnd(raw);
      const end = endText ? readDate(endText, zone, tz) : null;
      return makeDate(start, hasTime(startText) || (!!endText && hasTime(endText)), end);
    }
    case 'person':
      return checkList(asStringArray(raw).map(person));
    case 'created_by':
    case 'last_edited_by': {
      const [uid] = asStringArray(raw);
      return uid ? person(uid) : null;
    }
    case 'relation':
      return checkList(asStringArray(raw).map(page));
    case 'files':
      return checkList(asFiles(raw).map((f) => f.name || f.url));
    default:
      return null;
  }
}
