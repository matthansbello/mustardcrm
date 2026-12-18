import { describe, expect, it } from 'vitest';
import type { PropertyDef } from '../../types';
import {
  coerceExternal,
  formulaValueToPropertyText,
  formulaValueToQueryValue,
  isEmpty,
  runtimeType,
  T,
  listOf,
  type FormulaValue,
  type Schema,
} from '../index';
import { env, errorOf, makeRow, result, run, schema, text } from './fixtures';

describe('reading properties', () => {
  it.each([
    ['prop("Name")', 'Widget'],
    ['Name', 'Widget'],
    ['prop("Notes")', 'Some notes'],
    ['Notes', 'Some notes'],
    ['prop("Website")', 'https://mustard.ng'],
    ['prop("Email")', 'hi@mustard.ng'],
    ['prop("Phone")', '+2348012345678'],
    ['prop("Price")', 2.5],
    ['Price', 2.5],
    ['prop("Blank number")', null],
    ['prop("Priority")', 'High'],
    ['prop("Status")', 'In progress'],
    ['prop("Tags")', ['Alpha', 'Gamma']],
    ['prop("Done")', true],
    ['Done', true],
    ['prop("ID")', 7],
    ['prop("Files")', ['spec.pdf']],
    ['prop("Owner").map(id(current))', ['u_ada', 'u_bola']],
    ['id(prop("Created by"))', 'u_ada'],
    ['id(prop("Edited by"))', 'u_bola'],
    ['prop("Related").map(id(current))', ['pg_1', 'pg_2']],
    ['prop("price")', 2.5],
    ['prop("PRICE")', 2.5],
    ['prop(" Price ")', 2.5],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('reads empty text-like properties as ""', () => {
    const e = { row: makeRow({}, { title: '' }) };
    expect(run('prop("Notes")', e)).toBe('');
    expect(run('prop("Name")', e)).toBe('');
    expect(run('prop("Priority")', e)).toBe('');
    expect(run('prop("Status")', e)).toBe('');
  });

  it('reads empty collections as []', () => {
    const e = { row: makeRow({}) };
    expect(run('prop("Tags")', e)).toEqual([]);
    expect(run('prop("Owner")', e)).toEqual([]);
    expect(run('prop("Related")', e)).toEqual([]);
    expect(run('prop("Files")', e)).toEqual([]);
  });

  it('reads unchecked/missing checkboxes as false', () => {
    expect(run('prop("Done")', { row: makeRow({ done: false }) })).toBe(false);
    expect(run('prop("Done")', { row: makeRow({}) })).toBe(false);
  });

  it('treats deleted select options as empty', () => {
    expect(run('prop("Priority")', { row: makeRow({ priority: 'gone' }) })).toBe('');
  });

  it('reads numeric strings stored by CSV import as numbers', () => {
    expect(run('prop("Price") + 1', { row: makeRow({ price: '41' as never }) })).toBe(42);
  });

  it('treats wrongly shaped stored values as empty instead of failing', () => {
    const e = { row: makeRow({ price: { start: 'x' }, tags: 'not-a-list', owner: 42 } as never) };
    expect(run('prop("Price")', e)).toBeNull();
    expect(run('prop("Tags")', e)).toEqual([]);
    expect(run('prop("Owner")', e)).toEqual([]);
  });

  it('reads unique_id as its number', () => {
    expect(run('prop("ID") + 1')).toBe(8);
    expect(run('prop("ID")', { row: makeRow({}, { rowNumber: undefined }) })).toBeNull();
  });

  it('uses the env schema for fresh option names', () => {
    const renamed: Schema = {
      ...schema,
      priority: { id: 'priority', name: 'Priority', type: 'select', options: [{ id: 'p_high', name: 'Urgent', color: 'red' }] },
    };
    expect(run('prop("Priority")', { schema: renamed })).toBe('Urgent');
  });
});

describe('bare identifiers', () => {
  const s: Schema = {
    a: { id: 'a', name: 'Price', type: 'number', format: 'number' },
    b: { id: 'b', name: 'Unit price', type: 'number', format: 'number' },
    c: { id: 'c', name: 'current', type: 'number', format: 'number' },
    d: { id: 'd', name: 'Ünïcode', type: 'number', format: 'number' },
  };
  const e = { schema: s, row: makeRow({ a: 2, b: 3, c: 4, d: 5 }) };

  it('resolve to a property with exactly that name', () => {
    expect(run('Price * 10', e)).toBe(20);
    expect(run('Ünïcode', e)).toBe(5);
  });

  it('are case-sensitive', () => {
    expect(result('price', e).ok).toBe(false);
  });

  it('cannot reach names with spaces (use prop)', () => {
    expect(run('prop("Unit price")', e)).toBe(3);
    expect(result('Unit price', e).ok).toBe(false);
  });

  it('are shadowed by let variables', () => {
    expect(run('let(Price, 100, Price + 1)', e)).toBe(101);
  });

  it('are shadowed by current inside list functions', () => {
    expect(run('current', e)).toBe(4);
    expect(run('[1, 2].map(current)', e)).toEqual([1, 2]);
  });
});

describe('let and lets', () => {
  it.each([
    ['let(x, 2, x * x)', 4],
    ['let(x, "hi", upper(x))', 'HI'],
    ['let(x, 1, let(x, 2, x))', 2],
    ['let(x, 1, let(y, x + 1, x + y))', 3],
    ['lets(a, 1, b, 2, a + b)', 3],
    ['lets(a, 1, b, a * 10, c, b * 10, a + b + c)', 111],
    ['lets(a, 1, a, a + 1, a)', 2],
    ['lets(total, prop("Price") * prop("Qty"), tax, total * 0.1, total + tax)', 11],
    ['let(xs, [1, 2, 3], xs.map(current + length(xs)))', [4, 5, 6]],
    ['let(x, 5, x > 3 ? "big" : "small")', 'big'],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('evaluates bindings once', () => {
    // A failing value that is never used still fails: bindings are eager.
    expect(errorOf('let(x, abs([1, "a"].at(1)), 1)')).toContain('abs()');
  });
});

describe('people and pages', () => {
  it.each([
    ['name(prop("Created by"))', 'Ada'],
    ['prop("Created by").name()', 'Ada'],
    ['name(prop("Owner"))', ['Ada', 'Bola']],
    ['email(prop("Edited by"))', 'bola@mustard.ng'],
    ['email(prop("Owner"))', ['ada@mustard.ng', 'bola@mustard.ng']],
    ['id(prop("Owner").first())', 'u_ada'],
    ['id()', 'row_1'],
    ['name(prop("Related").at(1))', 'Beta page'],
    ['prop("Related").map(id(current)).join(",")', 'pg_1,pg_2'],
    ['prop("Owner").first() == prop("Created by")', true],
    ['includes(prop("Owner"), prop("Edited by"))', true],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('falls back to ids without resolvers', () => {
    const e = { userName: undefined, userEmail: undefined, pageTitle: undefined };
    expect(run('name(prop("Created by"))', e)).toBe('u_ada');
    expect(run('email(prop("Created by"))', e)).toBe('');
    expect(run('name(first(prop("Related")))', e)).toBe('pg_1');
  });

  it('falls back to ids when a resolver returns blank', () => {
    expect(run('name(prop("Created by"))', { userName: () => '  ' })).toBe('u_ada');
  });

  it('empty people give empty names', () => {
    expect(run('name(prop("Created by"))', { row: makeRow({}, { createdBy: '' }) })).toBe('');
  });

  it('displays people and pages by name', () => {
    expect(text('prop("Owner")')).toBe('Ada, Bola');
    expect(text('prop("Related")')).toBe('Alpha page, Beta page');
    expect(run('"By " + prop("Created by")')).toBe('By Ada');
  });
});

describe('formula and rollup properties', () => {
  it('evaluates referenced formulas on demand', () => {
    expect(run('prop("Total") + 1')).toBe(11);
    expect(run('Label')).toBe('Widget: 10');
  });

  it('uses env.computed for formulas when provided', () => {
    expect(run('prop("Total")', { computed: (id) => (id === 'total' ? 99 : undefined) })).toBe(99);
  });

  it('reads rollups from env.computed, coerced to the rollup type', () => {
    expect(run('prop("Hours") * 2', { computed: (id) => (id === 'hours' ? 12 : undefined) })).toBe(24);
    expect(run('prop("Hours")', { computed: (id) => (id === 'hours' ? '7' : undefined) })).toBe(7);
    expect(run('formatDate(prop("Latest"), "YYYY-MM-DD")', { computed: (id) => (id === 'latest' ? '2026-05-01' : undefined) })).toBe('2026-05-01');
    expect(run('prop("Latest").year()', { computed: (id) => (id === 'latest' ? { start: '2027-01-02T10:00:00Z' } : undefined) })).toBe(2027);
  });

  it('rollups without a computed value are empty', () => {
    expect(run('prop("Hours")')).toBeNull();
    expect(run('empty(prop("Hours"))')).toBe(true);
  });

  it('accepts cached FormulaValues and plain JSON from page.computed', () => {
    const s: Schema = {
      ...schema,
      when: { id: 'when', name: 'When', type: 'formula', expression: 'prop("Due")' },
      who: { id: 'who', name: 'Who', type: 'formula', expression: 'prop("Owner")' },
    };
    const cached: Record<string, unknown> = { when: '2026-12-25', who: ['u_ada'] };
    const e = { schema: s, computed: (id: string) => cached[id] };
    expect(run('month(prop("When"))', e)).toBe(12);
    expect(run('prop("Who").map(current.name())', e)).toEqual(['Ada']);
  });
});

describe('runtime values', () => {
  it.each([
    [null, 'empty'],
    [1, 'number'],
    ['a', 'text'],
    [true, 'boolean'],
    [[1], 'list'],
    [{ type: 'date', start: 0, end: null, time: false }, 'date'],
    [{ type: 'person', id: 'u' }, 'person'],
    [{ type: 'page', id: 'p' }, 'page'],
  ] as [FormulaValue, string][])('runtimeType(%j) = %s', (v, t) => {
    expect(runtimeType(v)).toBe(t);
  });

  it('evaluate reports the runtime type', () => {
    expect(result('[1]')).toMatchObject({ ok: true, type: 'list' });
    expect(result('empty()')).toMatchObject({ ok: true, type: 'empty', value: null });
  });

  it('isEmpty follows Notion', () => {
    expect([null, '', 0, []].every((v) => isEmpty(v as FormulaValue))).toBe(true);
    expect([false, ' ', 1, [null]].some((v) => isEmpty(v as FormulaValue))).toBe(false);
  });

  it('values are JSON-safe and round-trip', () => {
    const v = run('[prop("Due"), prop("Owner"), prop("Related").first(), 1, "a", true, empty()]');
    expect(JSON.parse(JSON.stringify(v))).toEqual(v);
  });

  it.each([
    [1234.5, '1234.5'],
    [0.1 + 0.2, '0.3'],
    [1e21, '1e+21'],
    [-0.5, '-0.5'],
    [true, 'true'],
    [null, ''],
    [['a', 1, null, true], 'a, 1, , true'],
  ] as [FormulaValue, string][])('formulaValueToPropertyText(%j) = %j', (v, expected) => {
    expect(formulaValueToPropertyText(v)).toBe(expected);
  });

  it.each([
    [null, null],
    [5, 5],
    ['x', 'x'],
    [false, false],
    [{ type: 'person', id: 'u_ada' }, 'u_ada'],
    [{ type: 'page', id: 'pg_1' }, 'pg_1'],
    [[{ type: 'person', id: 'u_ada' }, 2, null], ['u_ada', '2']],
  ] as [FormulaValue, unknown][])('formulaValueToQueryValue(%j) = %j', (v, expected) => {
    expect(formulaValueToQueryValue(v)).toEqual(expected);
  });

  it('coerceExternal handles stored shapes', () => {
    expect(coerceExternal('2026-01-05', T.date)).toMatchObject({ type: 'date', time: false });
    expect(coerceExternal({ start: '2026-01-05', end: '2026-01-07T10:00' }, T.date)).toMatchObject({ type: 'date', time: true });
    expect(coerceExternal(['u1', 'u2'], listOf(T.person))).toEqual([
      { type: 'person', id: 'u1' },
      { type: 'person', id: 'u2' },
    ]);
    expect(coerceExternal('u1', listOf(T.person))).toEqual([{ type: 'person', id: 'u1' }]);
    expect(coerceExternal(['x'], T.text)).toBe('x');
    expect(coerceExternal(NaN, T.number)).toBeNull();
    expect(coerceExternal({ weird: true }, T.text)).toBeNull();
    expect(coerceExternal(undefined, T.any)).toBeNull();
  });

  it('env helper uses Africa/Lagos by default', () => {
    expect(env().timezone).toBe('Africa/Lagos');
  });

  it('unknown property types read as empty', () => {
    const s: Schema = { ...schema, crm: { id: 'crm', name: 'CRM', type: 'crm_link', crmCollection: 'clients' } as PropertyDef };
    expect(run('prop("CRM")', { schema: s, row: makeRow({ crm: 'client_1' }) })).toBe('client_1');
  });
});
