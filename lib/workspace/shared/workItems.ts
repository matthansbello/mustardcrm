/**
 * Work management helpers shared by the server, Cloud Functions and tests (pure, no I/O):
 * - deriveComputed: the `computed` fields My Tasks queries (assignees, due date, done)
 * - reminderTargets: ws_reminders a row's date properties ask for
 * - nextRecurrence: when a recurring row template next makes a row
 */
import { DEFAULT_REMINDER_TIME } from './config';
import { asDateStart, asStringArray, statusGroupOf } from './query/values';
import { calendarDay, dayFromIndex, dayIndex, safeTimeZone, toInstant } from './query/dates';
import type { Database, DateValue, Page, PageComputed, PageIcon, PropertyDef, Recurrence } from './types';

/** A row on My Tasks (GET /api/ws/my-tasks). */
export interface MyTask {
  id: string;
  title: string;
  icon: PageIcon | null;
  databaseId: string;
  databaseTitle: string;
  dueAt: string | null;
  lastEditedAt: string;
}

export type TaskBucket = 'overdue' | 'today' | 'week' | 'later' | 'none';

/** Which My Tasks group a due date falls in, by calendar day in `tz` ("This week" = next 7 days). */
export function taskBucket(dueAt: string | null, nowMs: number, tz: string): TaskBucket {
  if (!dueAt) return 'none';
  const day = calendarDay(dueAt, tz);
  if (!day) return 'none';
  const today = calendarDay(new Date(nowMs).toISOString(), tz)!;
  const diff = dayIndex(day) - dayIndex(today);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff <= 7) return 'week';
  return 'later';
}

const DUE_NAMES = /^(due|due date|deadline|due on|date due)$/i;
const DONE_NAMES = /^(done|complete|completed|finished)$/i;

/** The date property that counts as a row's due date: one named like "Due", else the first. */
export function dueProperty(database: Pick<Database, 'properties' | 'propertyOrder'>): PropertyDef | null {
  const dates = orderedProps(database).filter((p) => p.type === 'date');
  return dates.find((p) => DUE_NAMES.test(p.name.trim())) ?? dates[0] ?? null;
}

function orderedProps(database: Pick<Database, 'properties' | 'propertyOrder'>): PropertyDef[] {
  const seen = new Set<string>();
  const out: PropertyDef[] = [];
  for (const id of database.propertyOrder) {
    const p = database.properties[id];
    if (p && !seen.has(id)) {
      seen.add(id);
      out.push(p);
    }
  }
  for (const p of Object.values(database.properties)) if (!seen.has(p.id)) out.push(p);
  return out;
}

/** My Tasks fields for a row. Templates and non-rows get nothing. */
export function deriveComputed(database: Pick<Database, 'properties' | 'propertyOrder'>, page: Pick<Page, 'properties' | 'isTemplate'>): Required<Pick<PageComputed, 'assigneeIds' | 'dueAt' | 'done'>> {
  const props = orderedProps(database);
  const values = page.properties ?? {};
  const assignees = new Set<string>();
  for (const p of props) if (p.type === 'person') for (const uid of asStringArray(values[p.id])) assignees.add(uid);
  const due = dueProperty(database);
  const dueAt = due ? asDateStart(values[due.id]) : null;
  let done = false;
  const status = props.find((p) => p.type === 'status');
  if (status) {
    const opt = asStringArray(values[status.id])[0];
    done = !!opt && statusGroupOf(status, opt) === 'complete';
  } else {
    const box = props.find((p) => p.type === 'checkbox' && DONE_NAMES.test(p.name.trim())) ?? props.find((p) => p.type === 'checkbox');
    done = !!(box && values[box.id] === true);
  }
  return { assigneeIds: page.isTemplate ? [] : [...assignees].sort().slice(0, 50), dueAt: page.isTemplate ? null : dueAt, done };
}

export interface ReminderTarget {
  propertyId: string;
  fireAt: string;
  label: string;
}

/** HH:mm, or the default. */
function hhmm(value: string | undefined): string {
  return value && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : DEFAULT_REMINDER_TIME;
}

/** Instant a reminder on `value` fires, or null when it has none / can't be placed. */
export function reminderFireAt(value: unknown, tz: string): number | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as DateValue;
  if (!v.reminder || typeof v.start !== 'string') return null;
  const minutes = Math.max(0, Math.min(60 * 24 * 60, Math.round(Number(v.reminder.minutesBefore) || 0)));
  const zone = safeTimeZone(tz);
  const allDay = /^\d{4}-\d{2}-\d{2}$/.test(v.start.trim());
  const base = allDay ? toInstant(`${v.start.trim()}T${hhmm(v.reminder.atTime)}`, zone) : toInstant(v.start, zone);
  return base === null ? null : base - minutes * 60_000;
}

/** Reminders a row asks for (one per date property with a reminder). */
export function reminderTargets(database: Pick<Database, 'properties' | 'propertyOrder'>, page: Pick<Page, 'properties' | 'title' | 'isTemplate' | 'deletedAt'>, tz: string): ReminderTarget[] {
  if (page.isTemplate || page.deletedAt) return [];
  const out: ReminderTarget[] = [];
  for (const p of orderedProps(database)) {
    if (p.type !== 'date') continue;
    const at = reminderFireAt(page.properties?.[p.id], tz);
    if (at === null) continue;
    out.push({ propertyId: p.id, fireAt: new Date(at).toISOString(), label: `${p.name}: ${page.title || 'Untitled'}` });
  }
  return out;
}

/** Doc id of a date-property reminder (one per row and property). */
export const reminderId = (pageId: string, propertyId: string) => `${pageId}_${propertyId}`;

// ---------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------

const MAX_STEPS = 800;

/** Weekday (0 = Sunday) of a YYYY-MM-DD day. */
function weekday(day: string): number {
  return (((dayIndex(day) + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * First run strictly after `afterMs` (epoch ms). Anchored on `startDay` (YYYY-MM-DD, the day
 * the rule was set or last ran) so "every 2 weeks" keeps its rhythm. Null when the rule is off
 * or invalid.
 */
export function nextRecurrence(rule: Recurrence, afterMs: number, startDay?: string): string | null {
  if (!rule.enabled) return null;
  const tz = safeTimeZone(rule.timezone);
  const time = hhmm(rule.time);
  const interval = Math.max(1, Math.min(365, Math.floor(rule.interval || 1)));
  const today = calendarDay(new Date(afterMs).toISOString(), tz);
  if (!today) return null;
  const anchor = startDay && /^\d{4}-\d{2}-\d{2}$/.test(startDay) ? startDay : today;
  const at = (day: string) => toInstant(`${day}T${time}`, tz);

  if (rule.frequency === 'daily') {
    const a = dayIndex(anchor);
    let i = Math.max(a, dayIndex(today));
    // Snap to the anchor's rhythm.
    i += (interval - ((i - a) % interval)) % interval;
    for (let step = 0; step < MAX_STEPS; step++, i += interval) {
      const ms = at(dayFromIndex(i));
      if (ms !== null && ms > afterMs) return new Date(ms).toISOString();
    }
    return null;
  }

  if (rule.frequency === 'weekly') {
    const days = (rule.weekdays?.length ? rule.weekdays : [weekday(anchor)]).filter((d) => d >= 0 && d <= 6);
    if (!days.length) return null;
    const a = dayIndex(anchor) - weekday(anchor); // Sunday of the anchor week
    for (let i = Math.max(dayIndex(today), dayIndex(anchor)), step = 0; step < MAX_STEPS; i++, step++) {
      const day = dayFromIndex(i);
      const weekNo = Math.floor((i - a) / 7);
      if (weekNo % interval !== 0 || !days.includes(weekday(day))) continue;
      const ms = at(day);
      if (ms !== null && ms > afterMs) return new Date(ms).toISOString();
    }
    return null;
  }

  // monthly
  const [ay, am] = anchor.split('-').map(Number);
  const [ty, tm] = today.split('-').map(Number);
  const want = Math.max(1, Math.min(31, rule.dayOfMonth || Number(anchor.slice(8, 10))));
  let months = Math.max(0, (ty - ay) * 12 + (tm - am));
  months += (interval - (months % interval)) % interval;
  for (let step = 0; step < MAX_STEPS; step++, months += interval) {
    const y = ay + Math.floor((am - 1 + months) / 12);
    const m = ((am - 1 + months) % 12) + 1;
    const d = Math.min(want, daysInMonth(y, m)); // the 31st becomes the last day of short months
    const ms = at(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
    if (ms !== null && ms > afterMs) return new Date(ms).toISOString();
  }
  return null;
}

/** Short description, e.g. "Every 2 weeks on Mon, Wed at 09:00". */
export function describeRecurrence(rule: Recurrence): string {
  const n = Math.max(1, rule.interval || 1);
  const at = ` at ${hhmm(rule.time)}`;
  if (rule.frequency === 'daily') return (n === 1 ? 'Every day' : `Every ${n} days`) + at;
  if (rule.frequency === 'weekly') {
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const days = rule.weekdays?.length ? ` on ${[...rule.weekdays].sort().map((d) => names[d]).join(', ')}` : '';
    return (n === 1 ? 'Every week' : `Every ${n} weeks`) + days + at;
  }
  const d = rule.dayOfMonth || 1;
  const suffix = d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th';
  return (n === 1 ? 'Every month' : `Every ${n} months`) + ` on the ${d}${suffix}` + at;
}
