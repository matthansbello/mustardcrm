import { describe, expect, it } from 'vitest';
import { MAX_TEXT_LENGTH } from '../limits';
import { errorOf, run } from './fixtures';

describe('text functions', () => {
  it.each([
    ['concat("a", "b", "c")', 'abc'],
    ['concat("n=", 1, ", ok=", true)', 'n=1, ok=true'],
    ['concat(prop("Name"), " #", prop("ID"))', 'Widget #7'],
    ['concat("a", empty(), "b")', 'ab'],
    ['concat([1, 2], [3])', [1, 2, 3]],
    ['concat([1], [], ["a"])', [1, 'a']],
    ['join(["a", "b", "c"], ", ")', 'a, b, c'],
    ['join(["a", "b"])', 'ab'],
    ['join([1, true, "x"], "-")', '1-true-x'],
    ['join([], ",")', ''],
    ['prop("Tags").join(" / ")', 'Alpha / Gamma'],
    ['length("Mustard")', 7],
    ['length("")', 0],
    ['length("héllo")', 5],
    ['length("👍🏽")', 2],
    ['length([1, 2, 3])', 3],
    ['length(prop("Notes"))', 10],
    ['contains("Mustard HQ", "HQ")', true],
    ['contains("Mustard", "hq")', false],
    ['contains("abc", "")', true],
    ['contains(["a", "b"], "b")', true],
    ['contains(prop("Email"), "@mustard")', true],
    ['lower("MiXeD")', 'mixed'],
    ['upper("mixed")', 'MIXED'],
    ['upper("straße")', 'STRASSE'],
    ['trim("  padded  ")', 'padded'],
    ['trim("\\n\\tx\\t")', 'x'],
    ['split("a,b,c", ",")', ['a', 'b', 'c']],
    ['split("a b c")', ['a', 'b', 'c']],
    ['split("abc", "")', ['a', 'b', 'c']],
    ['split("", ",")', ['']],
    ['split("a,,b", ",")', ['a', '', 'b']],
    ['slice("Mustard", 0, 4)', 'Must'],
    ['slice("Mustard", 4)', 'ard'],
    ['slice("Mustard", -3)', 'ard'],
    ['slice("Mustard", 1, -1)', 'ustar'],
    ['slice("Mustard", 10)', ''],
    ['slice("a👍b", 1, 2)', '👍'],
    ['repeat("ab", 3)', 'ababab'],
    ['repeat("x", 0)', ''],
    ['repeat("x", -2)', ''],
    ['repeat("x", 2.9)', 'xx'],
    ['padStart("7", 3, "0")', '007'],
    ['padStart(7, 3, "0")', '007'],
    ['padStart("abc", 2, "0")', 'abc'],
    ['padStart("x", 3)', '  x'],
    ['padEnd("ab", 4, ".")', 'ab..'],
    ['padEnd("ab", 5, "xy")', 'abxyx'],
    ['link("Site", "https://mustard.ng")', 'Site'],
    ['link("", "https://mustard.ng")', 'https://mustard.ng'],
    ['style("Overdue", "b", "red")', 'Overdue'],
    ['style(5, "i")', '5'],
    ['unstyle("Plain")', 'Plain'],
    ['unstyle("Plain", "b")', 'Plain'],
    ['"abc".upper().length()', 3],
    ['prop("Name").lower()', 'widget'],
    ['"a-b".split("-").join("+")', 'a+b'],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('treats empty text as ""', () => {
    expect(run('upper(empty())')).toBe('');
    expect(run('length(empty())')).toBe(0);
    expect(run('trim(empty())')).toBe('');
    expect(run('contains(empty(), "a")')).toBe(false);
  });
});

describe('regex functions', () => {
  it.each([
    ['test("hello", "^h")', true],
    ['test("hello", "^e")', false],
    ['test("2026-01-31", "^\\\\d{4}-\\\\d{2}-\\\\d{2}$")', true],
    ['test("ABC", "[a-z]")', false],
    ['test(123, "^\\\\d+$")', true],
    ['test("", "")', true],
    ['test(prop("Phone"), "^\\\\+234")', true],
    ['replace("a-b-c", "-", "+")', 'a+b-c'],
    ['replace("2026-01-31", "(\\\\d+)-(\\\\d+)-(\\\\d+)", "$3/$2/$1")', '31/01/2026'],
    ['replace("hello", "x", "y")', 'hello'],
    ['replace("hello", "l+", "L")', 'heLo'],
    ['replaceAll("a-b-c", "-", "+")', 'a+b+c'],
    ['replaceAll("a1b22c333", "\\\\d+", "#")', 'a#b#c#'],
    ['replaceAll("aaa", "a", "")', ''],
    ['replaceAll("hello world", "(\\\\w)(\\\\w*)", "$2$1")', 'elloh orldw'],
    ['replaceAll("x.y.z", "\\\\.", "/")', 'x/y/z'],
    ['replace(123, "2", "_")', '1_3'],
  ])('%s = %j', (src, expected) => {
    expect(run(src)).toEqual(expected);
  });

  it('rejects unsafe patterns built at runtime', () => {
    expect(errorOf('test("aaaa", "(a+)" + "+")')).toContain('Nested repetition');
    expect(errorOf('replaceAll("aaaa", "(a|" + "aa)+", "")')).toContain('can match the same text');
  });

  it('rejects invalid patterns built at runtime', () => {
    expect(errorOf('test("a", "[z-" + "a]")')).toContain('Invalid pattern');
  });
});

describe('text limits', () => {
  it('rejects repeat beyond the text limit before building it', () => {
    expect(errorOf(`repeat("ab", ${MAX_TEXT_LENGTH})`)).toContain('Text is too long');
  });

  it('rejects padStart beyond the text limit', () => {
    expect(errorOf(`padStart("a", ${MAX_TEXT_LENGTH + 1})`)).toContain('Text is too long');
  });

  it('rejects concatenations that grow past the limit', () => {
    expect(errorOf(`let(t, repeat("x", ${MAX_TEXT_LENGTH}), t + t)`)).toContain('Text is too long');
  });

  it('allows text right at the limit', () => {
    expect((run(`repeat("x", ${MAX_TEXT_LENGTH})`) as string).length).toBe(MAX_TEXT_LENGTH);
  });
});
