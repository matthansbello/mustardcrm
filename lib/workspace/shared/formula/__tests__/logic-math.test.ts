import { describe, expect, it } from 'vitest';
import { errorOf, result, run } from './fixtures';

describe('operators', () => {
  it.each([
    ['1 + 2', 3],
    ['10 - 4', 6],
    ['3 * 4', 12],
    ['10 / 4', 2.5],
    ['10 % 3', 1],
    ['-10 % 3', -1],
    ['2 ^ 10', 1024],
    ['2 ^ 3 ^ 2', 512],
    ['-2 ^ 2', -4],
    ['(-2) ^ 2', 4],
    ['1 + 2 * 3 - 4 / 2', 5],
    ['(1 + 2) * (3 - 1)', 6],
    ['0.1 + 0.2', 0.30000000000000004],
    ['+5', 5],
    ['--5', 5],
    ['"a" + "b"', 'ab'],
    ['"n=" + 5', 'n=5'],
    ['5 + " items"', '5 items'],
    ['"ok: " + true', 'ok: true'],
    ['1 == 1', true],
    ['1 == "1"', false],
    ['"a" != "b"', true],
    ['[1, 2] == [1, 2]', true],
    ['[1, 2] == [2, 1]', false],
    ['2 > 1', true],
    ['2 >= 2', true],
    ['1 < 1', false],
    ['1 <= 1', true],
    ['"apple" < "banana"', true],
    ['"item 2" < "item 10"', true],
    ['false < true', true],
    ['true and false', false],
    ['true && true', true],
    ['false or true', true],
    ['false || false', false],
    ['not false', true],
    ['!true', false],
    ['true ? "y" : "n"', 'y'],
    ['false ? "y" : "n"', 'n'],
    ['1 > 2 ? "a" : 2 > 1 ? "b" : "c"', 'b'],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('short-circuits and/or and the ternary (the other side is never evaluated)', () => {
    expect(run('false and 1 / 0 == 1')).toBe(false);
    expect(run('true or test("x", "(" + "")')).toBe(true);
    expect(run('true ? 1 : test("x", "(" + "")')).toBe(1);
  });

  it('treats division and modulo by zero as empty', () => {
    expect(run('1 / 0')).toBeNull();
    expect(run('5 % 0')).toBeNull();
  });

  it('turns overflow into empty', () => {
    expect(run('10 ^ 400')).toBeNull();
  });

  it('normalises -0 to 0', () => {
    expect(Object.is(run('-0'), 0)).toBe(true);
    expect(Object.is(run('0 * -1'), 0)).toBe(true);
  });
});

describe('logic functions', () => {
  it.each([
    ['if(true, 1, 2)', 1],
    ['if(false, 1, 2)', 2],
    ['if(false, 1)', null],
    ['if(prop("Done"), "done", "open")', 'done'],
    ['ifs(false, 1, true, 2, 3)', 2],
    ['ifs(false, 1, false, 2, 3)', 3],
    ['ifs(false, 1, false, 2)', null],
    ['ifs(true, "first", true, "second")', 'first'],
    ['and(true, true, true)', true],
    ['and(true, false)', false],
    ['or(false, false, true)', true],
    ['or(false, false)', false],
    ['not(true)', false],
    ['true.not()', false],
    ['empty("")', true],
    ['empty(0)', true],
    ['empty([])', true],
    ['empty(empty())', true],
    ['empty(false)', false],
    ['empty("x")', false],
    ['empty([0])', false],
    ['empty(prop("Blank number"))', true],
    ['empty(prop("Due"))', false],
    ['equal(1, 1)', true],
    ['equal("a", "A")', false],
    ['equal([1, [2]], [1, [2]])', true],
    ['unequal(1, 2)', true],
    ['unequal("x", "x")', false],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('only evaluates the chosen if/ifs branch', () => {
    expect(run('if(true, 1, test("x", "(" + ""))')).toBe(1);
    expect(run('ifs(true, 1, test("x", "(" + ""), 2)')).toBe(1);
  });

  it('short-circuits and()/or()', () => {
    expect(run('and(false, test("x", "(" + ""))')).toBe(false);
    expect(run('or(true, test("x", "(" + ""))')).toBe(true);
  });
});

describe('math functions', () => {
  it.each([
    ['add(2, 3)', 5],
    ['add("a", 1)', 'a1'],
    ['subtract(10, 3)', 7],
    ['multiply(4, 2.5)', 10],
    ['divide(9, 3)', 3],
    ['divide(1, 0)', null],
    ['pow(2, 8)', 256],
    ['pow(4, 0.5)', 2],
    ['mod(10, 3)', 1],
    ['mod(-7, 3)', -1],
    ['abs(-5)', 5],
    ['abs(5)', 5],
    ['round(2.5)', 3],
    ['round(-2.5)', -3],
    ['round(2.4)', 2],
    ['round(3.14159, 2)', 3.14],
    ['round(1.005, 2)', 1.01],
    ['round(1234.5678, -2)', 1200],
    ['round(0.1 + 0.2, 10)', 0.3],
    ['ceil(4.1)', 5],
    ['ceil(-4.1)', -4],
    ['floor(4.9)', 4],
    ['floor(-4.1)', -5],
    ['sqrt(16)', 4],
    ['sqrt(-1)', null],
    ['cbrt(27)', 3],
    ['sign(-3)', -1],
    ['sign(0)', 0],
    ['sign(9)', 1],
    ['exp(0)', 1],
    ['ln(1)', 0],
    ['ln(0)', null],
    ['log10(1000)', 3],
    ['log2(8)', 3],
    ['round(pi(), 4)', 3.1416],
    ['round(e(), 3)', 2.718],
    ['min(3, 1, 2)', 1],
    ['max(3, 1, 2)', 3],
    ['min([5, 4], 6)', 4],
    ['max([1, 9], [3])', 9],
    ['min([])', null],
    ['sum(1, 2, 3)', 6],
    ['sum([1, 2], 3)', 6],
    ['sum([])', 0],
    ['sum([1, empty(), 2])', 3],
    ['mean(1, 2, 6)', 3],
    ['mean([])', null],
    ['median([3, 1, 2])', 2],
    ['median([1, 5, 2, 8])', 3.5],
    ['median([7])', 7],
    ['toNumber("42")', 42],
    ['toNumber(" 1.5e3 ")', 1500],
    ['toNumber("1,234.5")', 1234.5],
    ['toNumber("abc")', null],
    ['toNumber("")', null],
    ['toNumber(true)', 1],
    ['toNumber(false)', 0],
    ['toNumber(7)', 7],
    ['toNumber(parseDate("1970-01-02T00:00:00Z"))', 86_400_000],
    ['format(42)', '42'],
    ['format(1.5)', '1.5'],
    ['format(0.1 + 0.2)', '0.3'],
    ['format(true)', 'true'],
    ['format([1, "a"])', '1, a'],
    ['format(empty())', ''],
    ['(-4).abs()', 4],
    ['2.pow(5)', 32],
    ['prop("Price").multiply(prop("Qty"))', 10],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('propagates empty through arithmetic and math functions', () => {
    for (const src of [
      'prop("Blank number") + 1',
      'prop("Blank number") * 2',
      '-prop("Blank number")',
      'abs(prop("Blank number"))',
      'round(prop("Blank number"), 2)',
      'pow(prop("Blank number"), 2)',
      'toNumber(empty())',
    ]) {
      expect(run(src), src).toBeNull();
    }
  });

  it('joins empty as "" when adding text', () => {
    expect(run('"x" + prop("Blank number")')).toBe('x');
  });

  it('sum/min/max skip empty values', () => {
    expect(run('sum(prop("Blank number"), 5)')).toBe(5);
    expect(run('max(prop("Blank number"), 2, 1)')).toBe(2);
  });

  it('reports runtime type errors for any-typed values', () => {
    expect(errorOf('sum(["a", 1].at(0))')).toContain('sum() expects a number but got text');
    expect(errorOf('abs(["a", 1].first())')).toContain('abs() expects a number');
    expect(errorOf('[1, "a"].at(1) - 1')).toContain('subtract() expects a number but got text');
  });

  it('locates runtime errors at the failing call', () => {
    const src = '1 + abs(["a", 1].first())';
    const r = result(src);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(src.slice(r.start, r.end)).toBe('abs(["a", 1].first())');
  });
});
