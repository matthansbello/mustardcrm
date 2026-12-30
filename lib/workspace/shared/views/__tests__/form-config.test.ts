import { describe, expect, it } from 'vitest';
import type { Database, PropertyDef } from '../../types';
import { resolveCalendarConfig, resolveChartConfig, resolveFormConfig, resolveTimelineConfig } from '../config';
import { defaultFormConfig, formFieldDefs, isFormEligible, normaliseUrl, validateField, validateSubmission, type FormFieldDef } from '../form';

const props: PropertyDef[] = [
  { id: 'title', name: 'Name', type: 'title' },
  { id: 'status', name: 'Status', type: 'status', groups: { todo: [{ id: 's1', name: 'New', color: 'gray' }], inProgress: [], complete: [] } },
  { id: 'tags', name: 'Tags', type: 'multi_select', options: [{ id: 'a', name: 'A', color: 'blue' }, { id: 'b', name: 'B', color: 'red' }] },
  { id: 'due', name: 'Due', type: 'date', includeTime: false, dateFormat: 'short' },
  { id: 'owner', name: 'Owner', type: 'person', allowMultiple: false },
  { id: 'files', name: 'Files', type: 'files' },
  { id: 'email', name: 'Email', type: 'email' },
  { id: 'formula', name: 'F', type: 'formula', expression: '1' },
  { id: 'created', name: 'Created', type: 'created_time' },
  { id: 'rel', name: 'Rel', type: 'relation', targetDatabaseId: 'x', twoWay: false },
];
const database: Pick<Database, 'title' | 'properties' | 'propertyOrder' | 'titlePropertyId'> = {
  title: 'Leads',
  properties: Object.fromEntries(props.map((p) => [p.id, p])),
  propertyOrder: props.map((p) => p.id),
  titlePropertyId: 'title',
};

describe('form eligibility', () => {
  it('excludes computed and relation properties', () => {
    const ids = defaultFormConfig(database).fields.map((f) => f.propertyId);
    expect(ids).toEqual(['title', 'status', 'tags', 'due', 'owner', 'files', 'email']);
    expect(defaultFormConfig(database).fields[0].required).toBe(true);
  });
  it('person and files are internal-only', () => {
    expect(isFormEligible(database.properties.owner, 'public')).toBe(false);
    expect(isFormEligible(database.properties.files, 'public')).toBe(false);
    expect(isFormEligible(database.properties.owner, 'internal')).toBe(true);
  });
  it('public field defs drop internal-only questions', () => {
    const form = defaultFormConfig(database);
    expect(formFieldDefs(database.properties, form, 'public').map((f) => f.propertyId)).toEqual(['title', 'status', 'tags', 'due', 'email']);
    expect(formFieldDefs(database.properties, { ...form, allowFileUploads: false }, 'internal').some((f) => f.type === 'files')).toBe(false);
  });
  it('uses custom labels and carries options', () => {
    const defs = formFieldDefs(database.properties, { fields: [{ propertyId: 'tags', label: ' Pick tags ', required: false }], allowFileUploads: false }, 'public');
    expect(defs[0]).toMatchObject({ label: 'Pick tags', options: [{ id: 'a' }, { id: 'b' }] });
  });
});

const f = (type: FormFieldDef['type'], extra: Partial<FormFieldDef> = {}): FormFieldDef => ({ propertyId: type, type, label: type, description: '', required: false, ...extra });
const pub = { audience: 'public' as const };
const internal = { audience: 'internal' as const, memberIds: new Set(['u1', 'u2']) };

describe('validateField', () => {
  it('required and optional blanks', () => {
    expect(validateField(f('text', { required: true }), '  ', pub)).toEqual({ ok: false, error: 'This question is required.' });
    expect(validateField(f('text'), '', pub)).toEqual({ ok: true, value: undefined });
  });
  it('emails, urls and phones', () => {
    expect(validateField(f('email'), 'a@b.co', pub).ok).toBe(true);
    expect(validateField(f('email'), 'nope', pub).ok).toBe(false);
    expect(validateField(f('url'), 'mustardhq.com', pub)).toEqual({ ok: true, value: 'https://mustardhq.com' });
    expect(validateField(f('url'), 'javascript:alert(1)', pub).ok).toBe(false);
    expect(validateField(f('phone'), '+234 801 234 5678', pub).ok).toBe(true);
    expect(validateField(f('phone'), 'call me', pub).ok).toBe(false);
  });
  it('numbers', () => {
    expect(validateField(f('number'), '12.5', pub)).toEqual({ ok: true, value: 12.5 });
    expect(validateField(f('number'), 'abc', pub).ok).toBe(false);
  });
  it('dates', () => {
    expect(validateField(f('date'), '2026-02-28', pub)).toEqual({ ok: true, value: { start: '2026-02-28', end: null } });
    expect(validateField(f('date'), '2026-02-30', pub).ok).toBe(false);
    expect(validateField(f('date'), '2026-02-03T10:00:00.000Z', pub).ok).toBe(false);
    expect(validateField(f('date', { includeTime: true }), '2026-02-03T10:00:00.000Z', pub).ok).toBe(true);
  });
  it('options', () => {
    const options = [{ id: 'a', name: 'A', color: 'blue' as const }];
    expect(validateField(f('select', { options }), 'a', pub).ok).toBe(true);
    expect(validateField(f('select', { options }), 'z', pub).ok).toBe(false);
    expect(validateField(f('multi_select', { options }), ['a', 'a'], pub)).toEqual({ ok: true, value: ['a'] });
    expect(validateField(f('multi_select', { options }), ['a', 'z'], pub).ok).toBe(false);
  });
  it('checkboxes', () => {
    expect(validateField(f('checkbox', { required: true }), false, pub).ok).toBe(false);
    expect(validateField(f('checkbox'), undefined, pub)).toEqual({ ok: true, value: false });
    expect(validateField(f('checkbox'), 'yes', pub).ok).toBe(false);
  });
  it('people are internal-only and must be members', () => {
    expect(validateField(f('person'), ['u1'], pub).ok).toBe(false);
    expect(validateField(f('person'), ['u1'], internal).ok).toBe(true);
    expect(validateField(f('person'), ['intruder'], internal).ok).toBe(false);
    expect(validateField(f('person', { allowMultiple: false }), ['u1', 'u2'], internal).ok).toBe(false);
  });
  it('files are internal-only and https', () => {
    expect(validateField(f('files'), [{ name: 'a', url: 'https://x/y' }], internal).ok).toBe(true);
    expect(validateField(f('files'), [{ name: 'a', url: 'http://x/y' }], internal).ok).toBe(false);
    expect(validateField(f('files'), [{ name: 'a', url: 'https://x/y' }], pub).ok).toBe(false);
  });
  it('caps text length', () => {
    expect(validateField(f('title'), 'x'.repeat(2001), pub).ok).toBe(false);
  });
});

describe('validateSubmission', () => {
  const fields = [f('title', { propertyId: 'title', required: true }), f('email', { propertyId: 'email' })];
  it('splits the title from properties', () => {
    expect(validateSubmission(fields, { title: ' Ada ', email: 'ada@x.io' }, pub)).toEqual({ ok: true, title: 'Ada', properties: { email: 'ada@x.io' } });
  });
  it('rejects unknown fields', () => {
    const r = validateSubmission(fields, { title: 'Ada', secret: 'x' }, pub);
    expect(r.ok).toBe(false);
  });
  it('reports per-field errors', () => {
    const r = validateSubmission(fields, { email: 'bad' }, pub);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.errors).sort()).toEqual(['email', 'title']);
  });
  it('rejects non-objects', () => {
    expect(validateSubmission(fields, [], pub).ok).toBe(false);
  });
  it('normalises urls', () => {
    expect(normaliseUrl('http://a.b/c')).toBe('http://a.b/c');
    expect(normaliseUrl('nohost')).toBeNull();
  });
});

describe('config resolution', () => {
  const db = { ...database, properties: { ...database.properties, n: { id: 'n', name: 'N', type: 'number', format: 'number' } as PropertyDef }, propertyOrder: [...database.propertyOrder, 'n'] };
  it('calendar picks the first date property', () => {
    expect(resolveCalendarConfig(db, { calendar: null })).toEqual({ datePropertyId: 'due', mode: 'month', showWeekends: true });
    expect(resolveCalendarConfig(db, { calendar: { datePropertyId: 'gone', mode: 'week', showWeekends: false } }).datePropertyId).toBe('due');
  });
  it('timeline drops an end equal to the start', () => {
    expect(resolveTimelineConfig(db, { timeline: { startPropertyId: 'due', endPropertyId: 'due', zoom: 'month', showDependencies: false } })).toMatchObject({ endPropertyId: null, zoom: 'month' });
  });
  it('chart defaults to status by count', () => {
    expect(resolveChartConfig(db, { chart: null })).toMatchObject({ chartType: 'bar', xPropertyId: 'status', yAggregation: 'count' });
    expect(resolveChartConfig(db, { chart: { chartType: 'line', xPropertyId: 'due', yAggregation: 'sum', yPropertyId: 'n' } })).toMatchObject({ yAggregation: 'sum', yPropertyId: 'n' });
  });
  it('form drops fields of deleted properties', () => {
    const r = resolveFormConfig(db, { form: { title: 'T', description: '', fields: [{ propertyId: 'gone', required: true }, { propertyId: 'email', required: false }], isPublic: false, submitMessage: '', allowFileUploads: false } });
    expect(r.fields.map((x) => x.propertyId)).toEqual(['email']);
  });
});
