import { describe, expect, it } from 'vitest';
import type { PropertyDef } from '../../types';
import {
  compileFormula,
  detectCycles,
  evaluateFormula,
  evaluateRowFormulas,
  evaluateRowFormulasDetailed,
  evaluationOrder,
  formulaDependencies,
  isTimeDependent,
  parseFormula,
  referencedProperties,
  type Schema,
} from '../index';
import { NOW, env, makeRow, schema } from './fixtures';

const f = (id: string, name: string, expression: string): PropertyDef => ({ id, name, type: 'formula', expression });
const num = (id: string, name: string): PropertyDef => ({ id, name, type: 'number', format: 'number' });

describe('referencedProperties', () => {
  it.each([
    ['prop("Price") * prop("Qty")', ['price', 'qty']],
    ['Price * Qty', ['price', 'qty']],
    ['prop("Price") + prop("Price")', ['price']],
    ['let(Price, 1, Price)', []],
    ['let(x, Price, x)', ['price']],
    ['[1].map(current + Price)', ['price']],
    ['prop("Nope") + 1', []],
    ['1 + 2', []],
    ['if(Done, prop("Total"), 0)', ['done', 'total']],
  ])('%s → %j', (src, expected) => {
    const ast = parseFormula(src).ast;
    expect(ast).not.toBeNull();
    expect(referencedProperties(ast!, schema).sort()).toEqual([...expected].sort());
  });
});

describe('formulaDependencies', () => {
  it('lists the properties each formula and rollup reads', () => {
    const deps = formulaDependencies(schema);
    expect(deps.total.sort()).toEqual(['price', 'qty']);
    expect(deps.label.sort()).toEqual(['title', 'total']);
    expect(deps.hours).toEqual(['rel']);
    expect(deps.price).toBeUndefined();
  });

  it('includes a self-relation rollup target in the same schema', () => {
    const s: Schema = {
      rel: { id: 'rel', name: 'Parent', type: 'relation', targetDatabaseId: 'self', twoWay: false },
      a: f('a', 'A', '1'),
      r: { id: 'r', name: 'R', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'a', aggregation: 'sum' },
    };
    expect(formulaDependencies(s).r).toEqual(['rel', 'a']);
  });

  it('gives unparseable formulas no dependencies', () => {
    expect(formulaDependencies({ x: f('x', 'X', '1 +') }).x).toEqual([]);
  });
});

describe('detectCycles', () => {
  it('finds no cycles in the fixture schema', () => {
    expect(detectCycles(schema)).toEqual([]);
  });

  it('finds a self reference', () => {
    expect(detectCycles({ a: f('a', 'A', 'prop("A") + 1') })).toEqual([['a', 'a']]);
  });

  it('finds a two-formula cycle', () => {
    expect(detectCycles({ a: f('a', 'A', 'prop("B")'), b: f('b', 'B', 'prop("A")') })).toEqual([['a', 'b', 'a']]);
  });

  it('finds a three-formula cycle with its path', () => {
    const s = { a: f('a', 'A', 'B + 1'), b: f('b', 'B', 'C + 1'), c: f('c', 'C', 'A + 1'), d: f('d', 'D', 'A') };
    expect(detectCycles(s)).toEqual([['a', 'b', 'c', 'a']]);
  });

  it('reports separate cycles separately', () => {
    const s = { a: f('a', 'A', 'B'), b: f('b', 'B', 'A'), x: f('x', 'X', 'Y'), y: f('y', 'Y', 'X') };
    expect(detectCycles(s)).toEqual([
      ['a', 'b', 'a'],
      ['x', 'y', 'x'],
    ]);
  });

  it('finds cycles through a rollup on a self-relation', () => {
    const s: Schema = {
      rel: { id: 'rel', name: 'Parent', type: 'relation', targetDatabaseId: 'self', twoWay: false },
      a: f('a', 'A', 'prop("R") + 1'),
      r: { id: 'r', name: 'R', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'a', aggregation: 'sum' },
    };
    expect(detectCycles(s)).toEqual([['a', 'r', 'a']]);
  });

  it('ignores let variables that shadow property names', () => {
    expect(detectCycles({ a: f('a', 'A', 'let(A, 1, A)') })).toEqual([]);
  });
});

describe('evaluationOrder', () => {
  it('orders formulas after their dependencies', () => {
    const s = { c: f('c', 'C', 'B * 2'), b: f('b', 'B', 'A + 1'), a: f('a', 'A', '1'), n: num('n', 'N') };
    expect(evaluationOrder(s)).toEqual({ order: ['a', 'b', 'c'], cycles: [], blocked: [] });
  });

  it('orders the fixture schema with rollups first', () => {
    const { order } = evaluationOrder(schema);
    expect(order.indexOf('total')).toBeLessThan(order.indexOf('label'));
    expect(order).toContain('hours');
  });

  it('blocks cycle members and everything downstream', () => {
    const s = { a: f('a', 'A', 'B'), b: f('b', 'B', 'A'), c: f('c', 'C', 'A + 1'), d: f('d', 'D', '1') };
    expect(evaluationOrder(s)).toEqual({ order: ['d'], cycles: [['a', 'b', 'a']], blocked: ['a', 'b', 'c'] });
  });

  it('handles diamonds', () => {
    const s = { top: f('top', 'Top', 'L + R'), l: f('l', 'L', 'Base'), r: f('r', 'R', 'Base * 2'), base: f('base', 'Base', '2') };
    expect(evaluationOrder(s).order).toEqual(['base', 'l', 'r', 'top']);
  });
});

describe('isTimeDependent', () => {
  it.each([
    ['now()', true],
    ['today()', true],
    ['dateBetween(prop("Due"), today(), "days")', true],
    ['prop("Due").dateAdd(1, "days")', false],
    ['1 + 1', false],
    ['if(false, now(), 1)', true],
    ['[1].map(today())', true],
    ['NOW()', true],
  ])('%s → %s', (src, expected) => {
    expect(isTimeDependent(src)).toBe(expected);
  });

  it('follows formula references when a schema is given', () => {
    const s = { a: f('a', 'A', 'today()'), b: f('b', 'B', 'A'), c: f('c', 'C', 'B'), d: f('d', 'D', '1') };
    expect(isTimeDependent('prop("C")', s)).toBe(true);
    expect(isTimeDependent('prop("C")')).toBe(false);
    expect(isTimeDependent('prop("D")', s)).toBe(false);
  });

  it('terminates on cyclic schemas', () => {
    const s = { a: f('a', 'A', 'B'), b: f('b', 'B', 'A') };
    expect(isTimeDependent('A', s)).toBe(false);
  });

  it('is exposed on compiled formulas', () => {
    expect(compileFormula('today()', schema).timeDependent).toBe(true);
    expect(compileFormula('1', schema).timeDependent).toBe(false);
    const s = { ...schema, t: f('t', 'T', 'now()') };
    expect(compileFormula('prop("T")', s).timeDependent).toBe(true);
  });

  it('accepts an AST', () => {
    expect(isTimeDependent(parseFormula('now()').ast!)).toBe(true);
  });
});

describe('evaluateRowFormulas', () => {
  const s: Schema = {
    price: num('price', 'Price'),
    qty: num('qty', 'Qty'),
    sub: f('sub', 'Subtotal', 'Price * Qty'),
    tax: f('tax', 'Tax', 'prop("Subtotal") * 0.1'),
    total: f('total', 'Total', 'prop("Subtotal") + prop("Tax")'),
    label: f('label', 'Label', '"Total: " + format(round(prop("Total"), 2))'),
    bad: f('bad', 'Bad', '1 +'),
    usesBad: f('usesBad', 'Uses bad', 'prop("Bad") + 1'),
    loopA: f('loopA', 'Loop A', 'prop("Loop B")'),
    loopB: f('loopB', 'Loop B', 'prop("Loop A")'),
    afterLoop: f('afterLoop', 'After loop', 'prop("Loop A")'),
    roll: { id: 'roll', name: 'Roll', type: 'rollup', relationPropertyId: 'x', targetPropertyId: 'y', aggregation: 'count' },
    usesRoll: f('usesRoll', 'Uses roll', 'prop("Roll") * 2'),
  };
  const row = makeRow({ price: 10, qty: 3 });
  const base = { now: NOW, timezone: 'Africa/Lagos' };

  it('evaluates every formula in dependency order', () => {
    const out = evaluateRowFormulas(row, s, base);
    expect(out.sub).toBe(30);
    expect(out.tax).toBe(3);
    expect(out.total).toBe(33);
    expect(out.label).toBe('Total: 33');
  });

  it('returns null for broken, cyclic and downstream formulas, with reasons in the detailed form', () => {
    const out = evaluateRowFormulas(row, s, base);
    expect(out.bad).toBeNull();
    expect(out.usesBad).toBeNull();
    expect(out.loopA).toBeNull();
    expect(out.afterLoop).toBeNull();
    const detailed = evaluateRowFormulasDetailed(row, s, base);
    expect(detailed.loopA).toEqual({ ok: false, error: 'Circular reference: Loop A → Loop B → Loop A' });
    expect(detailed.afterLoop).toEqual({ ok: false, error: 'Depends on a formula with a circular reference' });
    expect(detailed.bad.ok).toBe(false);
    expect(detailed.usesBad.ok).toBe(false);
    expect(detailed.total).toMatchObject({ ok: true, value: 33, type: 'number' });
  });

  it('passes rollup values through env.computed', () => {
    const out = evaluateRowFormulas(row, s, { ...base, computed: (id) => (id === 'roll' ? 4 : undefined) });
    expect(out.usesRoll).toBe(8);
    expect(evaluateRowFormulas(row, s, base).usesRoll).toBeNull();
  });

  it('only returns formula properties', () => {
    expect(Object.keys(evaluateRowFormulas(row, s, base)).sort()).toEqual(
      ['afterLoop', 'bad', 'label', 'loopA', 'loopB', 'sub', 'tax', 'total', 'usesBad', 'usesRoll'].sort(),
    );
  });

  it('evaluates thousands of rows quickly with cached compilation', () => {
    const started = Date.now();
    let sum = 0;
    for (let i = 0; i < 2000; i++) {
      const out = evaluateRowFormulas(makeRow({ price: i, qty: 2 }), s, base);
      sum += out.total as number;
    }
    expect(sum).toBeCloseTo(2.2 * ((1999 * 2000) / 2), 4);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('matches evaluating a single formula with on-demand dependencies', () => {
    const r = evaluateFormula(compileFormula(s.total.type === 'formula' ? s.total.expression : '', s, 'total'), { ...env(), schema: s, row });
    expect(r).toMatchObject({ ok: true, value: 33 });
  });

  it('reports a runtime cycle when evaluating a cyclic formula directly', () => {
    const r = evaluateFormula(compileFormula('prop("Loop B")', s, 'loopA'), { ...env(), schema: s, row });
    expect(r.ok).toBe(false);
  });
});
