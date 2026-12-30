import { describe, expect, it } from 'vitest';
import { makeContext } from '../../../shared/query';
import type { RowRecord } from '../../../shared/types';
import { buildSchema, detectColumns, driveFileIdFrom, parseDate, parseNumber, rowsForSheet, sheetRowsToRows, spreadsheetIdFrom } from '../sheetsMapping';

describe('cell parsers', () => {
  it('parses numbers, currency and percents', () => {
    expect(parseNumber('1,234.5')).toEqual({ value: 1234.5, kind: 'number', currency: undefined });
    expect(parseNumber('₦2,000')).toMatchObject({ value: 2000, kind: 'currency', currency: 'NGN' });
    expect(parseNumber('$ 12')).toMatchObject({ value: 12, kind: 'currency', currency: 'USD' });
    expect(parseNumber('25%')).toMatchObject({ value: 0.25, kind: 'percent' });
    expect(parseNumber('(5)')).toMatchObject({ value: -5 });
    expect(parseNumber('12a')).toBeNull();
    expect(parseNumber('1,23')).toBeNull();
  });

  it('parses dates in several formats', () => {
    expect(parseDate('2026-03-05')).toBe('2026-03-05');
    expect(parseDate('05/03/2026')).toBe('2026-03-05');
    expect(parseDate('05/03/2026', 'mdy')).toBe('2026-05-03');
    expect(parseDate('5 Mar 2026 14:30')).toBe('2026-03-05T14:30');
    expect(parseDate('March 5, 2026 2:30 pm')).toBe('2026-03-05T14:30');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate('soon')).toBeNull();
  });
});

describe('detectColumns', () => {
  const header = ['Task', 'Status', 'Tags', 'Due', 'Budget', 'Done', 'Owner email', 'Link', 'Notes', 'Phone', 'Share'];
  const rows = [
    ['Write brief', 'Todo', 'design, copy', '13/01/2026', '₦1,000', 'TRUE', 'a@x.com', 'https://a.b', 'Long free text one', '+234 801 234 5678', '10%'],
    ['Review', 'Done', 'copy', '14/01/2026', '₦2,500.50', 'FALSE', 'b@x.com', 'https://c.d', 'Something else', '08012345678', '25%'],
    ['Ship', 'Todo', 'design', '15/01/2026', '₦300', 'TRUE', 'c@x.com', 'https://e.f', 'Third note', '+44 20 7946 0958', '5%'],
    ['Party', 'Done', 'design, fun', '', '', 'FALSE', '', '', 'Fourth', '', ''],
  ];
  const cols = detectColumns(header, rows);
  const typeOf = (name: string) => cols.find((c) => c.name === name)!;

  it('detects each column type', () => {
    expect(typeOf('Task').type).toBe('title');
    expect(typeOf('Status')).toMatchObject({ type: 'select', options: ['Todo', 'Done'] });
    expect(typeOf('Tags')).toMatchObject({ type: 'multi_select', options: ['design', 'copy', 'fun'] });
    expect(typeOf('Due')).toMatchObject({ type: 'date', dateOrder: 'dmy', includeTime: false });
    expect(typeOf('Budget')).toMatchObject({ type: 'number', numberFormat: 'currency', currency: 'NGN' });
    expect(typeOf('Done').type).toBe('checkbox');
    expect(typeOf('Owner email').type).toBe('email');
    expect(typeOf('Link').type).toBe('url');
    expect(typeOf('Notes').type).toBe('text');
    expect(typeOf('Phone').type).toBe('phone');
    expect(typeOf('Share')).toMatchObject({ type: 'number', numberFormat: 'percent' });
  });

  it('makes duplicate header names unique and names blank headers', () => {
    const c = detectColumns(['Name', 'Name', ''], [['a', 'b', 'c']]);
    expect(c.map((x) => x.name)).toEqual(['Name', 'Name (2)', 'Column 3']);
  });

  it('builds a schema and row values (option ids, dates, numbers)', () => {
    const schema = buildSchema(cols);
    expect(schema.propertyOrder[0]).toBe(schema.titlePropertyId);
    const out = sheetRowsToRows(cols, schema, rows);
    expect(out[0].title).toBe('Write brief');
    const prop = (name: string) => Object.values(schema.properties).find((p) => p.name === name)!;
    const status = prop('Status');
    expect(status.type === 'select' && status.options.find((o) => o.id === out[0].properties[status.id])?.name).toBe('Todo');
    expect(out[0].properties[prop('Due').id]).toEqual({ start: '2026-01-13', end: null });
    expect(out[1].properties[prop('Budget').id]).toBe(2500.5);
    expect(out[0].properties[prop('Done').id]).toBe(true);
    expect((out[0].properties[prop('Tags').id] as string[]).length).toBe(2);
    expect(out[3].properties[prop('Due').id]).toBeUndefined();
  });
});

describe('rowsForSheet', () => {
  it('writes a header and readable values in order', () => {
    const schema = {
      title: { id: 'title', name: 'Name', type: 'title' as const },
      n: { id: 'n', name: 'Points', type: 'number' as const, format: 'number' as const },
      d: { id: 'd', name: 'Due', type: 'date' as const, includeTime: false, dateFormat: 'short' as const },
      c: { id: 'c', name: 'Done', type: 'checkbox' as const },
      p: { id: 'p', name: 'Owner', type: 'person' as const, allowMultiple: true },
    };
    const row: RowRecord = { id: 'r', title: 'Task', properties: { n: 3, d: { start: '2026-01-05' }, c: true, p: ['u1'] }, createdAt: '', createdBy: '', lastEditedAt: '', lastEditedBy: '', sortKey: 'a' };
    const out = rowsForSheet([row], schema, ['title', 'n', 'd', 'c', 'p'], makeContext({ userName: () => 'Ada' }));
    expect(out).toEqual([
      ['Name', 'Points', 'Due', 'Done', 'Owner'],
      ['Task', 3, 'Jan 5, 2026', true, 'Ada'],
    ]);
  });
});

describe('ids from links', () => {
  it('extracts spreadsheet and doc ids', () => {
    const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
    expect(spreadsheetIdFrom(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`)).toBe(id);
    expect(driveFileIdFrom(`https://docs.google.com/document/d/${id}/edit`)).toBe(id);
    expect(driveFileIdFrom(`https://drive.google.com/open?id=${id}`)).toBe(id);
    expect(spreadsheetIdFrom('not a link')).toBeNull();
  });
});
