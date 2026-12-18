import { describe, expect, it } from 'vitest';
import { compileFormula, evaluateFormula } from '../index';
import { MAX_LIST_SIZE, MAX_STEPS } from '../limits';
import { env, errorOf, run, schema } from './fixtures';

describe('list functions', () => {
  it.each([
    ['[1, 2, 3]', [1, 2, 3]],
    ['[]', []],
    ['at([10, 20, 30], 0)', 10],
    ['at([10, 20, 30], 2)', 30],
    ['at([10, 20, 30], -1)', 30],
    ['at([10, 20, 30], -3)', 10],
    ['at([10, 20, 30], 3)', null],
    ['at([10, 20, 30], -4)', null],
    ['at([10, 20, 30], 1.9)', 20],
    ['first([4, 5])', 4],
    ['first([])', null],
    ['last([4, 5])', 5],
    ['last([])', null],
    ['sort([3, 1, 2])', [1, 2, 3]],
    ['sort([10, 9, 100])', [9, 10, 100]],
    ['sort(["banana", "Apple", "cherry"])', ['Apple', 'banana', 'cherry']],
    ['sort(["item 10", "item 2"])', ['item 2', 'item 10']],
    ['sort([true, false])', [false, true]],
    ['sort([2, "a", 1])', [1, 2, 'a']],
    ['sort([3, empty(), 1])', [1, 3, null]],
    ['sort(["bb", "a", "ccc"], length(current))', ['a', 'bb', 'ccc']],
    ['sort([1, 2, 3], -current)', [3, 2, 1]],
    ['reverse([1, 2, 3])', [3, 2, 1]],
    ['reverse([])', []],
    ['unique([1, 2, 1, 3, 2])', [1, 2, 3]],
    ['unique(["a", "A", "a"])', ['a', 'A']],
    ['unique([[1], [1], [2]])', [[1], [2]]],
    ['unique([1, "1"])', [1, '1']],
    ['includes([1, 2, 3], 2)', true],
    ['includes([1, 2, 3], 4)', false],
    ['includes(["a"], "A")', false],
    ['includes([[1, 2]], [1, 2])', true],
    ['includes("Mustard", "tar")', true],
    ['flat([[1, 2], [3], 4])', [1, 2, 3, 4]],
    ['flat([[1, [2]], [3]])', [1, [2], 3]],
    ['flat([])', []],
    ['slice([1, 2, 3, 4], 1, 3)', [2, 3]],
    ['slice([1, 2, 3, 4], -2)', [3, 4]],
    ['length(prop("Tags"))', 2],
    ['prop("Tags").sort().reverse()', ['Gamma', 'Alpha']],
    ['prop("Tags").includes("Alpha")', true],
    ['sum(prop("Tags").map(length(current)))', 10],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('does not mutate list literals or property values when sorting/reversing', () => {
    expect(run('let(l, [3, 1, 2], [sort(l), l])')).toEqual([
      [1, 2, 3],
      [3, 1, 2],
    ]);
    expect(run('let(l, [1, 2], [reverse(l), l])')).toEqual([
      [2, 1],
      [1, 2],
    ]);
  });

  it('sorts dates chronologically', () => {
    expect(run('sort([parseDate("2026-03-01"), parseDate("2026-01-01")]).map(month(current))')).toEqual([1, 3]);
  });

  it('treats empty lists as []', () => {
    expect(run('length(prop("Tags"))', { row: { ...env().row, properties: {} } })).toBe(0);
    expect(run('first(prop("Owner"))', { row: { ...env().row, properties: {} } })).toBeNull();
  });
});

describe('lambda list functions with current and index', () => {
  it.each([
    ['map([1, 2, 3], current * 10)', [10, 20, 30]],
    ['map([1, 2, 3], index)', [0, 1, 2]],
    ['map(["a", "b"], current + index)', ['a0', 'b1']],
    ['[1, 2, 3].map(current * current)', [1, 4, 9]],
    ['map([], current)', []],
    ['filter([1, 5, 10], current > 3)', [5, 10]],
    ['filter([1, 2, 3, 4], index % 2 == 0)', [1, 3]],
    ['filter(["a", "", "b"], not empty(current))', ['a', 'b']],
    ['find([1, 5, 10], current > 3)', 5],
    ['find([1, 2], current > 3)', null],
    ['findIndex(["a", "b", "c"], current == "c")', 2],
    ['findIndex(["a"], current == "z")', -1],
    ['some([1, 2, 3], current > 2)', true],
    ['some([1, 2, 3], current > 5)', false],
    ['some([], true)', false],
    ['every([2, 4], current % 2 == 0)', true],
    ['every([2, 3], current % 2 == 0)', false],
    ['every([], false)', true],
    ['count([1, 2, 3])', 3],
    ['count([1, 2, 3], current >= 2)', 2],
    ['count([], true)', 0],
    ['[1, 2, 3, 4].filter(current > 1).map(current * 2).sum()', 18],
    ['map([[1, 2], [3]], length(current))', [2, 1]],
    ['map([[1, 2], [3]], map(current, current * 10))', [[10, 20], [30]]],
    ['map([1, 2], let(outer, current, map([10, 20], outer + current)))', [
      [11, 21],
      [12, 22],
    ]],
    ['map([1, 2], [index, map(["a", "b"], index)])', [
      [0, [0, 1]],
      [1, [0, 1]],
    ]],
    ['prop("Owner").map(current.name())', ['Ada', 'Bola']],
    ['prop("Owner").filter(current.name() == "Bola").map(id(current))', ['u_bola']],
    ['prop("Related").map(current.name())', ['Alpha page', 'Beta page']],
    ['prop("Tags").map(upper(current)).join("|")', 'ALPHA|GAMMA'],
    ['lets(t, 3, [1, 5].filter(current > t))', [5]],
    ['map([1, 2], let(x, current * 2, x + index))', [2, 5]],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('only evaluates find/some/every until the answer is known', () => {
    // The 3rd item would fail (abs of text) if evaluated.
    expect(run('find([1, 5, "x"], abs(current) > 3)')).toBe(5);
    expect(run('some([1, 5, "x"], abs(current) > 3)')).toBe(true);
    expect(run('every([1, -5, "x"], abs(current) < 3)')).toBe(false);
  });

  it('reports runtime type errors inside lambdas', () => {
    expect(errorOf('map([1, "x"], abs(current))')).toContain('abs() expects a number but got text');
  });
});

describe('large lists', () => {
  const big = `split(repeat("x,", ${MAX_LIST_SIZE - 1}) + "x", ",")`;

  it(`builds a list of ${MAX_LIST_SIZE} items`, () => {
    expect(run(`length(${big})`)).toBe(MAX_LIST_SIZE);
  });

  it('maps, filters, sorts and sums a large list', () => {
    expect(run(`${big}.map(index).filter(current % 2 == 0).length()`)).toBe(MAX_LIST_SIZE / 2);
    expect(run(`sum(${big}.map(index))`)).toBe(((MAX_LIST_SIZE - 1) * MAX_LIST_SIZE) / 2);
    expect(run(`first(sort(${big}.map(-index)))`)).toBe(-(MAX_LIST_SIZE - 1));
    expect(run(`length(unique(${big}.map(index % 7)))`)).toBe(7);
  });

  it('rejects lists longer than the limit', () => {
    expect(errorOf(`split(repeat("x,", ${MAX_LIST_SIZE}) + "x", ",")`)).toContain('List is too long');
    expect(errorOf(`concat(${big}, [1])`)).toContain('List is too long');
    expect(errorOf(`flat([${big}, [1]])`)).toContain('List is too long');
  });

  it('rejects stored relations longer than the limit', () => {
    const ids = Array.from({ length: MAX_LIST_SIZE + 1 }, (_, i) => `pg_${i}`);
    expect(errorOf('length(prop("Related"))', { row: { ...env().row, properties: { rel: ids } } })).toContain('List is too long');
  });

  it('handles a relation with thousands of pages', () => {
    const ids = Array.from({ length: 5000 }, (_, i) => `pg_${i}`);
    expect(run('prop("Related").map(id(current)).filter(current.contains("99")).length()', { row: { ...env().row, properties: { rel: ids } } })).toBe(
      ids.filter((id) => id.includes('99')).length,
    );
  });

  it('stops nested loops that exceed the step budget', () => {
    expect(errorOf(`${big}.map(${big}.length()).length()`)).toContain('too much work');
  });

  it('a step-heavy formula fails cleanly and the next evaluation starts fresh', () => {
    const heavy = compileFormula(`${big}.map(${big}.count()).length()`, schema);
    expect(evaluateFormula(heavy, env()).ok).toBe(false);
    expect(evaluateFormula(compileFormula('1 + 1', schema), env())).toMatchObject({ ok: true, value: 2 });
    expect(MAX_STEPS).toBeGreaterThan(MAX_LIST_SIZE * 10);
  });
});
