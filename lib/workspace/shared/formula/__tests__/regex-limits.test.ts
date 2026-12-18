import { describe, expect, it } from 'vitest';
import {
  FORMULA_FUNCTIONS,
  REGEX_INPUT_LIMITS,
  analyzePattern,
  checkFormula,
  compileFormula,
  evaluateFormula,
  lookupFunction,
  parseFormula,
  validatePattern,
  type FormulaEnv,
} from '../index';
import { MAX_FORMULA_DEPTH } from '../limits';
import { env, errorOf, makeRow, run, schema } from './fixtures';

describe('regex guard: static analysis', () => {
  it.each([
    'abc',
    '^\\d{3}-\\d{4}$',
    '[a-z]+@[a-z]+\\.com',
    '(foo|bar)+',
    '(a|b)*c',
    '(https?://)?www',
    '(\\.\\d+)?',
    '^(?:\\+234|0)\\d{10}$',
    '\\bword\\b',
    '(?<year>\\d{4})-(?<month>\\d{2})',
    '[(]+',
    'a{2,5}',
    '(?=x)x',
    '.*',
  ])('accepts %s', (pattern) => {
    expect(validatePattern(pattern)).toBeNull();
  });

  it.each([
    ['(a+)+', 'Nested repetition'],
    ['(a*)*', 'Nested repetition'],
    ['(a+)*b', 'Nested repetition'],
    ['(\\w+\\s?)*$', 'Nested repetition'],
    ['((ab)+)+', 'Nested repetition'],
    ['(a?){20}', 'Nested repetition'],
    ['(.*a){5}', 'Nested repetition'],
    ['(a|aa)+', 'can match the same text'],
    ['(a|a)*', 'can match the same text'],
    ['(\\d|x)+', 'can match the same text'],
    ['(.|a)+', 'can match the same text'],
    ['(a|)+', 'can match the same text'],
    ['(a)\\1', 'Backreferences'],
    ['(?<n>a)\\k<n>', 'Backreferences'],
    ['a*b*c*d*', 'too many open-ended repeats'],
    ['a?'.repeat(17), 'too many quantifiers'],
    ['x'.repeat(301), 'too long'],
    ['(abc', 'Unclosed group'],
    ['abc)', 'Unmatched'],
    ['[abc', 'Unclosed character class'],
    ['*a', 'Quantifier without anything to repeat'],
    ['abc\\', 'lone backslash'],
    ['a{3,1}', 'Invalid pattern'],
  ])('rejects %s', (pattern, reason) => {
    expect(validatePattern(pattern)).toContain(reason);
  });

  it('counts open-ended quantifiers to set the input budget', () => {
    expect(analyzePattern('abc')).toMatchObject({ ok: true, unbounded: 0, maxInput: REGEX_INPUT_LIMITS[0] });
    expect(analyzePattern('a+b')).toMatchObject({ ok: true, unbounded: 1, maxInput: REGEX_INPUT_LIMITS[1] });
    expect(analyzePattern('.*a.*b')).toMatchObject({ ok: true, unbounded: 2, maxInput: REGEX_INPUT_LIMITS[2] });
    expect(analyzePattern('a{1,50}')).toMatchObject({ ok: true, unbounded: 1 });
    expect(analyzePattern('a{1,5}')).toMatchObject({ ok: true, unbounded: 0 });
  });

  it('treats escaped metacharacters as literals', () => {
    expect(validatePattern('\\(a+\\)+')).toBeNull();
  });
});

describe('regex guard: runtime', () => {
  it('runs typical patterns on long text quickly', () => {
    const started = Date.now();
    expect(run('test(repeat("a", 4999) + "b", "a+b")')).toBe(true);
    expect(run('test(repeat("a", 4999) + "c", "a+b")')).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('caps input length by pattern complexity', () => {
    expect(errorOf('test(repeat("a", 301), ".*a.*b")')).toContain('Text is too long for this pattern');
    expect(run('test(repeat("a", 300), ".*a.*b")')).toBe(false);
    expect(errorOf('test(repeat("a", 81), "a*a*a*b")')).toContain('Text is too long for this pattern');
    expect(run('test(repeat("a", 80), "a*a*a*b")')).toBe(false);
    expect(errorOf('test(repeat("a", 5001), "a+b")')).toContain('Text is too long for this pattern');
    expect(errorOf('test(repeat("a", 10001), "a")')).toContain('Text is too long for this pattern');
    expect(run('test(repeat("a", 10000), "b")')).toBe(false);
  });

  it('never runs a catastrophic pattern even when assembled at runtime', () => {
    const started = Date.now();
    expect(errorOf('test(repeat("a", 30) + "!", "^(a" + "+)+$")')).toContain('Nested repetition');
    expect(errorOf('test(repeat("a", 30) + "!", "^(a|" + "a)+$")')).toContain('can match the same text');
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('reports pattern errors at the literal in the editor', () => {
    const src = 'test(prop("Name"), "(x+)+")';
    const [e] = checkFormula(src, schema).errors;
    expect(src.slice(e.start, e.end)).toBe('"(x+)+"');
  });

  it('caps replaceAll output size', () => {
    expect(errorOf('replaceAll(repeat("a", 5000), "a", repeat("b", 100))')).toContain('too long');
  });
});

describe('robustness', () => {
  it('evaluateFormula never throws, whatever the env', () => {
    const broken = { ...env(), row: null, schema: null } as unknown as FormulaEnv;
    for (const src of ['1', 'prop("Price")', 'id()', 'today()', 'Price * 2', '[1].map(current)']) {
      expect(() => evaluateFormula(compileFormula(src, schema), broken)).not.toThrow();
    }
  });

  it('survives resolver callbacks that throw', () => {
    const r = evaluateFormula(compileFormula('name(prop("Created by"))', schema), {
      ...env(),
      userName: () => {
        throw new Error('boom');
      },
    });
    expect(r).toEqual({ ok: false, error: 'boom' });
  });

  it('survives an invalid now', () => {
    const r = evaluateFormula(compileFormula('formatDate(now(), "YYYY")', schema), { ...env(), now: new Date(NaN) });
    expect(typeof r.ok).toBe('boolean');
  });

  it('returns type errors instead of evaluating', () => {
    const r = evaluateFormula(compileFormula('1 + true', schema), env());
    expect(r).toMatchObject({ ok: false, error: 'Cannot add number and boolean', start: 4, end: 8 });
  });

  it('returns parse errors instead of evaluating', () => {
    expect(evaluateFormula(compileFormula('(', schema), env())).toMatchObject({ ok: false });
  });

  it('caches compilation per schema and expression', () => {
    expect(compileFormula('1 + 2', schema)).toBe(compileFormula('1 + 2', schema));
    expect(compileFormula('1 + 2', { ...schema })).not.toBe(compileFormula('1 + 2', schema));
  });

  it('stops deep formula → formula chains', () => {
    const chain: Record<string, { id: string; name: string; type: 'formula'; expression: string }> = {};
    const n = MAX_FORMULA_DEPTH + 5;
    for (let i = 0; i < n; i++) chain[`f${i}`] = { id: `f${i}`, name: `F${i}`, type: 'formula', expression: i === n - 1 ? '1' : `F${i + 1} + 1` };
    const r = evaluateFormula(compileFormula('F0', chain), { ...env(), schema: chain, row: makeRow() });
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.error).toContain('too deeply');
    const short = evaluateFormula(compileFormula(`F${n - 10}`, chain), { ...env(), schema: chain, row: makeRow() });
    expect(short).toMatchObject({ ok: true, value: 10 });
  });

  it('never uses eval or new Function', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const dir = path.resolve(__dirname, '..');
    for (const file of fs.readdirSync(dir).filter((f: string) => f.endsWith('.ts'))) {
      const src = fs.readFileSync(path.join(dir, file), 'utf8');
      expect(src, file).not.toMatch(/\beval\(|new Function\(/);
    }
  });
});

describe('function metadata', () => {
  const REQUIRED = {
    logic: ['if', 'ifs', 'and', 'or', 'not', 'empty', 'equal', 'unequal'],
    math: ['add', 'subtract', 'multiply', 'divide', 'pow', 'mod', 'abs', 'round', 'ceil', 'floor', 'sqrt', 'min', 'max', 'sum', 'mean', 'median', 'sign', 'exp', 'ln', 'log10', 'toNumber', 'format'],
    text: ['concat', 'join', 'length', 'contains', 'test', 'replace', 'replaceAll', 'lower', 'upper', 'trim', 'split', 'slice', 'repeat', 'padStart', 'padEnd', 'link', 'style', 'unstyle'],
    date: ['now', 'today', 'dateAdd', 'dateSubtract', 'dateBetween', 'dateRange', 'dateStart', 'dateEnd', 'formatDate', 'parseDate', 'year', 'month', 'week', 'day', 'hour', 'minute', 'timestamp', 'fromTimestamp'],
    list: ['at', 'first', 'last', 'sort', 'reverse', 'unique', 'includes', 'flat', 'map', 'filter', 'find', 'findIndex', 'some', 'every', 'count'],
    people: ['name', 'email', 'id'],
  } as const;

  for (const [category, names] of Object.entries(REQUIRED)) {
    it(`provides every §9.1 ${category} function`, () => {
      for (const name of names) {
        const info = FORMULA_FUNCTIONS.find((f) => f.name === name);
        expect(info, name).toBeDefined();
        expect(info!.category).toBe(category);
      }
    });
  }

  it('documents every function with a signature, description and parseable example', () => {
    for (const f of FORMULA_FUNCTIONS) {
      expect(f.signature.startsWith(`${f.name}(`), f.name).toBe(true);
      expect(f.description.length, f.name).toBeGreaterThan(10);
      expect(parseFormula(f.example).errors, `${f.name}: ${f.example}`).toEqual([]);
      expect(f.example, f.name).toContain(f.name);
      expect(f.minArgs).toBeLessThanOrEqual(f.maxArgs);
    }
  });

  it('has unique names', () => {
    const names = FORMULA_FUNCTIONS.map((f) => f.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('looks functions up case-insensitively', () => {
    expect(lookupFunction('DATEADD')?.name).toBe('dateAdd');
    expect(lookupFunction('nope')).toBeUndefined();
  });

  it('examples that only use fixture properties type-check', () => {
    const names = new Set(Object.values(schema).map((p) => p.name));
    for (const f of FORMULA_FUNCTIONS) {
      const props = [...f.example.matchAll(/prop\("([^"]+)"\)/g)].map((m) => m[1]);
      if (props.every((p) => names.has(p))) {
        expect(checkFormula(f.example, schema).errors, `${f.name}: ${f.example}`).toEqual([]);
      }
    }
  });
});
