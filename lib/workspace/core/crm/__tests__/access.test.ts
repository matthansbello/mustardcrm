import { describe, expect, it } from 'vitest';
import { canViewCrmRecord, isCrmViewer, projectCrmFields, resolveCrmRecords, searchCrmRecords, viewCrmRecord, type CrmDoc, type CrmViewer } from '../access';
import { sanitizeValue } from '../../../shared/propertyValues';
import {
  displayFieldsOf,
  isCrmCollection,
  sanitizeCrmLinkValue,
  sanitizeDisplayFields,
  crmRecordLabel,
} from '../../../shared/crmLink';
import { makeContext, matchesFilter, matchesSearch, valueToText } from '../../../shared/query';
import type { PropertyDef, RowRecord } from '../../../shared/types';

const admin: CrmViewer = { uid: 'ada', workspaceRole: 'admin', crmRole: 'admin', crmStatus: 'active' };
const rep: CrmViewer = { uid: 'bob', workspaceRole: 'member', crmRole: 'sales_rep', crmStatus: 'active' };
const owner: CrmViewer = { uid: 'olu', workspaceRole: 'owner', crmRole: 'manager', crmStatus: 'active' };
const guest: CrmViewer = { uid: 'gus', workspaceRole: 'guest', crmRole: null, crmStatus: null };
const deactivated: CrmViewer = { uid: 'dee', workspaceRole: 'member', crmRole: 'sales_rep', crmStatus: 'inactive' };
const guestWithCrmDoc: CrmViewer = { uid: 'gus2', workspaceRole: 'guest', crmRole: 'sales_rep', crmStatus: 'active' };

const contacts: Record<string, CrmDoc> = {
  c1: { firstName: 'Chi', lastName: 'Okafor', email: 'chi@acme.ng', phone: '+234 1', visibleTo: ['bob'], ownerId: 'bob', customFields: { secret: 'x' }, notes: 'private' },
  c2: { firstName: 'Dami', lastName: 'Ade', email: 'dami@beta.ng', visibleTo: ['ada'], ownerId: 'ada' },
  c3: { firstName: '', lastName: '', email: 'noname@x.com', visibleTo: ['bob', 'ada'] },
};
const docs = new Map<string, CrmDoc | undefined>(Object.entries(contacts));

describe('CRM viewer', () => {
  it('only active, non-guest CRM members are viewers', () => {
    expect(isCrmViewer(admin)).toBe(true);
    expect(isCrmViewer(rep)).toBe(true);
    expect(isCrmViewer(owner)).toBe(true);
    expect(isCrmViewer(guest)).toBe(false);
    expect(isCrmViewer(guestWithCrmDoc)).toBe(false);
    expect(isCrmViewer(deactivated)).toBe(false);
  });

  it('contacts follow visibleTo unless admin; companies/deals are team-wide', () => {
    expect(canViewCrmRecord(rep, 'contacts', contacts.c1)).toBe(true);
    expect(canViewCrmRecord(rep, 'contacts', contacts.c2)).toBe(false);
    expect(canViewCrmRecord(owner, 'contacts', contacts.c1)).toBe(false);
    expect(canViewCrmRecord(admin, 'contacts', contacts.c1)).toBe(true);
    expect(canViewCrmRecord(rep, 'contacts', { email: 'x' })).toBe(false);
    expect(canViewCrmRecord(rep, 'companies', { name: 'Acme' })).toBe(true);
    expect(canViewCrmRecord(rep, 'deals', { title: 'Big' })).toBe(true);
    expect(canViewCrmRecord(guest, 'companies', { name: 'Acme' })).toBe(false);
  });
});

describe('resolveCrmRecords', () => {
  it('returns restricted placeholders for hidden and missing contacts (indistinguishable)', () => {
    const out = resolveCrmRecords(rep, 'contacts', ['c1', 'c2', 'nope'], docs);
    expect(out[0]).toMatchObject({ id: 'c1', status: 'ok', label: 'Chi Okafor' });
    expect(out[1]).toEqual({ id: 'c2', collection: 'contacts', status: 'restricted' });
    expect(out[2]).toEqual({ id: 'nope', collection: 'contacts', status: 'restricted' });
    expect(crmRecordLabel(out[1])).toBe('Restricted record');
  });

  it('says "missing" only for team-wide collections', () => {
    expect(viewCrmRecord(rep, 'companies', 'x', undefined).status).toBe('missing');
    expect(viewCrmRecord(rep, 'deals', 'x', undefined).status).toBe('missing');
  });

  it('guests get nothing but placeholders', () => {
    const out = resolveCrmRecords(guest, 'contacts', ['c1', 'c2'], docs);
    expect(out.every((r) => r.status === 'restricted')).toBe(true);
    expect(viewCrmRecord(guest, 'companies', 'x', { name: 'Acme' }).status).toBe('restricted');
  });

  it('exposes whitelisted fields only', () => {
    const v = viewCrmRecord(admin, 'contacts', 'c1', contacts.c1);
    if (v.status !== 'ok') throw new Error('expected ok');
    expect(Object.keys(v.fields).sort()).toEqual(['companyName', 'email', 'lifecycleStage', 'name', 'phone', 'tags', 'title']);
    expect(JSON.stringify(v)).not.toContain('private');
    expect(JSON.stringify(v)).not.toContain('secret');
    expect(JSON.stringify(v)).not.toContain('visibleTo');
    expect(v.href).toBe('/contacts?contact=c1');
  });

  it('falls back to the email as a label', () => {
    expect(viewCrmRecord(admin, 'contacts', 'c3', contacts.c3)).toMatchObject({ label: 'noname@x.com' });
  });

  it('projects deals and companies', () => {
    expect(projectCrmFields('deals', { title: 'Big', value: 5000, stage: 'won', ownerId: 'x', contactId: 'c1' })).toEqual({
      title: 'Big',
      stage: 'won',
      value: 5000,
      expectedCloseDate: null,
    });
    expect(projectCrmFields('companies', { name: 'Acme', domain: 'acme.ng', contactIds: ['c1'] })).toEqual({ name: 'Acme', domain: 'acme.ng', industry: null, size: null });
  });
});

describe('searchCrmRecords', () => {
  const candidates = Object.entries(contacts).map(([id, data]) => ({ id, data }));
  it('never returns records the caller cannot see', () => {
    expect(searchCrmRecords(rep, 'contacts', candidates, '').map((r) => r.id)).toEqual(['c1', 'c3']);
    expect(searchCrmRecords(rep, 'contacts', candidates, 'dami')).toEqual([]);
    expect(searchCrmRecords(admin, 'contacts', candidates, 'dami').map((r) => r.id)).toEqual(['c2']);
    expect(searchCrmRecords(guest, 'contacts', candidates, '')).toEqual([]);
  });
  it('matches every word across whitelisted fields only', () => {
    expect(searchCrmRecords(admin, 'contacts', candidates, 'chi acme').map((r) => r.id)).toEqual(['c1']);
    expect(searchCrmRecords(admin, 'contacts', candidates, 'private')).toEqual([]);
  });
  it('ranks label prefix matches first and honours the limit', () => {
    const many = [
      { id: 'a', data: { name: 'Zed Labs', domain: 'acme.io' } },
      { id: 'b', data: { name: 'Acme', domain: 'acme.ng' } },
    ];
    expect(searchCrmRecords(rep, 'companies', many, 'acme').map((r) => r.id)).toEqual(['b', 'a']);
    expect(searchCrmRecords(rep, 'companies', many, '', 1)).toHaveLength(1);
  });
});

describe('crm_link values and settings', () => {
  const prop = { id: 'p', name: 'Client', type: 'crm_link', crmCollection: 'contacts' } as PropertyDef;

  it('keeps short id strings only', () => {
    expect(sanitizeCrmLinkValue(['c1', 'c1', ' c2 ', 'Chi Okafor', 'chi@acme.ng', 5, null, 'x'.repeat(129)])).toEqual(['c1', 'c2']);
    expect(sanitizeCrmLinkValue('c1, c2')).toEqual(['c1', 'c2']);
    expect(sanitizeCrmLinkValue({ id: 'c1' })).toEqual([]);
    expect(sanitizeCrmLinkValue(Array.from({ length: 40 }, (_, i) => `id${i}`))).toHaveLength(25);
    expect(sanitizeValue(prop, ['c1', 'a b'])).toEqual(['c1']);
    expect(sanitizeValue(prop, null)).toBeNull();
  });

  it('whitelists collections and display fields', () => {
    expect(isCrmCollection('contacts')).toBe(true);
    expect(isCrmCollection('users')).toBe(false);
    expect(isCrmCollection('sequences')).toBe(false);
    expect(sanitizeDisplayFields('contacts', ['email', 'visibleTo', 'customFields', 'name', 'phone'])).toEqual(['email', 'phone']);
    expect(displayFieldsOf({ crmCollection: 'clients' })).toEqual([]);
    expect(displayFieldsOf({ crmCollection: 'deals' })).toEqual(['stage', 'value']);
  });

  it('search, filter and text use resolved labels, ids otherwise', () => {
    const row: RowRecord = { id: 'r1', title: 'Row', properties: { p: ['c1', 'c2'] } } as unknown as RowRecord;
    const labels: Record<string, string> = { c1: 'Chi Okafor', c2: 'Restricted record' };
    const ctx = makeContext({ crmLabel: (_c, id) => labels[id] });
    const schema = { p: prop };
    expect(valueToText(row.properties.p, prop, ctx)).toBe('Chi Okafor, Restricted record');
    expect(valueToText(row.properties.p, prop)).toBe('c1, c2');
    expect(matchesSearch(row, 'okafor', schema, ctx)).toBe(true);
    const cond = (operator: 'contains' | 'does_not_contain' | 'is_empty', value?: string) => ({
      kind: 'group' as const,
      conjunction: 'and' as const,
      children: [{ kind: 'condition' as const, propertyId: 'p', operator, value }],
    });
    expect(matchesFilter(row, cond('contains', 'chi') as never, schema, ctx)).toBe(true);
    expect(matchesFilter(row, cond('does_not_contain', 'chi') as never, schema, ctx)).toBe(false);
    expect(matchesFilter(row, cond('is_empty') as never, schema, ctx)).toBe(false);
  });
});
