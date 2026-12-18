import { describe, expect, it } from 'vitest';
import type { PropertyDef } from '../../types';
import { checkFormula, propertyType, typeToString, type Schema } from '../index';
import { P, schema, typeErrors, typeOf } from './fixtures';

describe('property type mapping', () => {
  it.each([
    [P.title, 'text'],
    [P.notes, 'text'],
    [P.url, 'text'],
    [P.email, 'text'],
    [P.phone, 'text'],
    [P.priority, 'text'],
    [P.status, 'text'],
    [P.tags, 'list of text'],
    [P.files, 'list of text'],
    [P.price, 'number'],
    [P.uid, 'number'],
    [P.done, 'boolean'],
    [P.due, 'date'],
    [P.created, 'date'],
    [P.edited, 'date'],
    [P.owner, 'list of person'],
    [P.creator, 'person'],
    [P.editor, 'person'],
    [P.rel, 'list of page'],
    [P.hours, 'number'],
    [P.latest, 'date'],
  ] as [PropertyDef, string][])('%s → %s', (prop, expected) => {
    expect(typeToString(propertyType(prop))).toBe(expected);
  });

  it.each([
    ['count', 'number'],
    ['percent_checked', 'number'],
    ['earliest', 'date'],
    ['show_original', 'list'],
  ] as const)('rollup %s → %s', (aggregation, expected) => {
    const prop: PropertyDef = { id: 'r', name: 'R', type: 'rollup', relationPropertyId: 'rel', targetPropertyId: 'x', aggregation };
    expect(typeToString(propertyType(prop))).toBe(expected);
  });

  it('types formula properties by checking their expressions', () => {
    expect(typeOf('prop("Total")')).toBe('number');
    expect(typeOf('prop("Label")')).toBe('text');
  });
});

describe('expression types', () => {
  it.each([
    ['1', 'number'],
    ['"a"', 'text'],
    ['true', 'boolean'],
    ['[1, 2]', 'list<number>'],
    ['["a", 1]', 'list<any>'],
    ['[]', 'list<any>'],
    ['[[1], [2]]', 'list<list>'],
    ['1 + 2', 'number'],
    ['"a" + 1', 'text'],
    ['1 + "a"', 'text'],
    ['1 > 2', 'boolean'],
    ['"a" == 1', 'boolean'],
    ['not true', 'boolean'],
    ['-prop("Price")', 'number'],
    ['true ? 1 : 2', 'number'],
    ['true ? 1 : "a"', 'any'],
    ['if(true, 1, empty())', 'number'],
    ['if(true, "a")', 'text'],
    ['ifs(true, 1, false, 2, 3)', 'number'],
    ['empty()', 'empty'],
    ['let(x, 1, x + 1)', 'number'],
    ['lets(a, "x", b, 2, a + b)', 'text'],
    ['prop("Tags").map(length(current))', 'list<number>'],
    ['prop("Tags").filter(current == "Alpha")', 'list<text>'],
    ['prop("Tags").find(current == "Alpha")', 'text'],
    ['prop("Owner").first()', 'person'],
    ['prop("Owner").map(current.name())', 'list<text>'],
    ['prop("Owner").name()', 'list<text>'],
    ['prop("Created by").name()', 'text'],
    ['prop("Related").map(current.id())', 'list<text>'],
    ['[1, 2].map([current])', 'list<list>'],
    ['flat([[1], [2]])', 'list<number>'],
    ['concat([1], [2])', 'list<number>'],
    ['concat("a", 1)', 'text'],
    ['slice([1, 2], 1)', 'list<number>'],
    ['slice("ab", 1)', 'text'],
    ['now().dateAdd(1, "days")', 'date'],
    ['dateBetween(now(), today(), "days")', 'number'],
    ['Price * Qty', 'number'],
    ['at(prop("Tags"), 0)', 'text'],
    ['sort(prop("Owner"))', 'list<person>'],
    ['id()', 'text'],
    ['count([1], current > 0)', 'number'],
    ['prop("Hours") + 1', 'number'],
  ])('%s : %s', (src, expected) => {
    expect(typeOf(src)).toBe(expected);
  });

  it('reports a resultType for the property', () => {
    expect(checkFormula('1 + 1', schema).resultType).toBe('number');
    expect(checkFormula('[1]', schema).resultType).toBe('list');
    expect(checkFormula('true ? 1 : "a"', schema).resultType).toBeNull();
    expect(checkFormula('1 +', schema).resultType).toBeNull();
  });
});

describe('type errors with ranges', () => {
  it.each([
    ['1 + true', 'Cannot add number and boolean', 'true'],
    ['"a" - 1', '"-" needs numbers but got text', '"a"'],
    ['1 * "b"', '"*" needs numbers but got text', '"b"'],
    ['[1] + 1', 'Cannot use + with a list', '[1]'],
    ['1 > "a"', 'Cannot compare number with text', '1 > "a"'],
    ['[1] < [2]', 'Cannot compare list of number values', '[1]'],
    ['1 and true', '"and" needs true/false values but got number', '1'],
    ['true or "x"', '"or" needs true/false values but got text', '"x"'],
    ['not 1', '"not" needs a true/false value but got number', '1'],
    ['-"a"', '"-" needs a number but got text', '"a"'],
    ['1 ? 2 : 3', 'Condition must be true or false', '1'],
    ['if(1, 2, 3)', 'if() expects boolean for "condition" but got number', '1'],
    ['ifs(1, 2, 3)', 'Condition must be true or false', '1'],
    ['prop("Nope")', 'Unknown property "Nope"', '"Nope"'],
    ['Nope + 1', 'Unknown name "Nope"', 'Nope'],
    ['notes', 'Did you mean prop("Notes")?', 'notes'],
    ['upper', 'upper is a function; call it with parentheses', 'upper'],
    ['current', '"current" can only be used inside', 'current'],
    ['foo(1)', 'Unknown function "foo"', 'foo'],
    ['abs()', 'abs() takes 1 argument but got 0', 'abs()'],
    ['abs(1, 2)', 'abs() takes 1 argument but got 2', 'abs(1, 2)'],
    ['round(1, 2, 3)', 'round() takes 1 to 2 arguments but got 3', 'round(1, 2, 3)'],
    ['1.abs(2)', 'including the value before the dot', '1.abs(2)'],
    ['upper(1)', 'upper() expects text for "text" but got number', '1'],
    ['sum("a")', 'expects number or list of numbers', '"a"'],
    ['sum(["a"])', 'expects number or list of numbers', '["a"]'],
    ['sum()', 'sum() needs at least one number or list', 'sum()'],
    ['length(1)', 'length() expects text or list', '1'],
    ['dateAdd(1, 1, "days")', 'dateAdd() expects date for "date" but got number', '1'],
    ['dateAdd(now(), 1, "fortnights")', 'Unknown unit "fortnights"', '"fortnights"'],
    ['dateBetween(now(), now(), "decades")', 'Unknown unit "decades"', '"decades"'],
    ['test("a", "(a+)+")', 'Nested repetition', '"(a+)+"'],
    ['replace("a", "(", "")', 'Unclosed group', '"("'],
    ['replace("a", "[z-a]", "")', 'Invalid pattern', '"[z-a]"'],
    ['[1, 2].filter(current + 1)', 'The condition must be true or false', 'current + 1'],
    ['map(1, current)', 'map() expects list for "list" but got number', '1'],
    ['concat([1], "a")', 'concat() needs either all lists or no lists', 'concat([1], "a")'],
    ['name(1)', 'name() expects person or page or list', '1'],
    ['add(1, true)', 'add(): Cannot add number and boolean', 'add(1, true)'],
    ['let(x, 1, y)', 'Unknown name "y"', 'y'],
  ])('%s → %s', (src, message, slice) => {
    const errors = typeErrors(src);
    expect(errors.length).toBeGreaterThan(0);
    const match = errors.find(([m]) => m.includes(message));
    expect(match, JSON.stringify(errors)).toBeDefined();
    expect(match?.[1]).toBe(slice);
  });

  it('reports several errors at once, sorted by position', () => {
    const errors = typeErrors('upper(1) + foo() + prop("Nope")');
    expect(errors.map(([, s]) => s)).toEqual(['1', 'foo', '"Nope"']);
  });

  it('scopes let variables to their body', () => {
    expect(typeErrors('let(x, 1, x) + x').map(([m]) => m)).toEqual(['Unknown name "x". Use prop("Name") to refer to a property']);
  });

  it('allows later lets bindings to use earlier ones, not the reverse', () => {
    expect(typeErrors('lets(a, 1, b, a + 1, b)')).toEqual([]);
    expect(typeErrors('lets(a, b, b, 1, a)')[0][1]).toBe('b');
  });

  it('binds current/index only inside the lambda argument', () => {
    expect(typeErrors('map([1], current + index)')).toEqual([]);
    expect(typeErrors('map([current], 1)')[0][0]).toContain('"current" can only be used inside');
  });

  it('lets variables shadow properties', () => {
    expect(typeOf('let(Price, "x", Price)')).toBe('text');
  });

  it('accepts function names case-insensitively', () => {
    expect(typeOf('DATEADD(now(), 1, "days")')).toBe('date');
    expect(typeOf('Upper("a")')).toBe('text');
  });
});

describe('formula references and cycles', () => {
  const cyc: Schema = {
    a: { id: 'a', name: 'A', type: 'formula', expression: 'prop("B") + 1' },
    b: { id: 'b', name: 'B', type: 'formula', expression: 'prop("A") + 1' },
    c: { id: 'c', name: 'C', type: 'formula', expression: 'prop("A") * 2' },
    s: { id: 's', name: 'S', type: 'formula', expression: 'prop("S")' },
    bad: { id: 'bad', name: 'Bad', type: 'formula', expression: '1 +' },
    n: { id: 'n', name: 'N', type: 'number', format: 'number' },
  };

  it('reports a self reference', () => {
    expect(typeErrors('prop("S") + 1', cyc, 's')).toEqual([['A formula cannot refer to itself', 'prop("S")']]);
  });

  it('reports a cycle through another formula with the path', () => {
    const errors = typeErrors('prop("B") + 1', cyc, 'a');
    expect(errors[0][0]).toBe('Circular reference: A → B → A');
    expect(errors[0][1]).toBe('prop("B")');
  });

  it('reports a cycle that a draft expression would create', () => {
    const draft: Schema = { ...cyc, b: { id: 'b', name: 'B', type: 'formula', expression: 'prop("N")' } };
    expect(typeErrors('prop("B")', draft, 'a')).toEqual([]);
    const draft2: Schema = { ...draft, b: { id: 'b', name: 'B', type: 'formula', expression: 'prop("C")' } };
    expect(typeErrors('prop("B")', draft2, 'a')[0][0]).toContain('Circular reference');
  });

  it('flags references to formulas that have errors', () => {
    expect(typeErrors('prop("Bad") + 1', cyc)[0][0]).toContain('Formula "Bad" has an error');
  });

  it('flags downstream formulas of a cycle', () => {
    expect(typeErrors('prop("C")', cyc)[0][0]).toContain('Circular reference');
  });
});
