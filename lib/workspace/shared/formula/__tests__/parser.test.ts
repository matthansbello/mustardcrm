import { describe, expect, it } from 'vitest';
import { parseFormula, tokenize, type FormulaNode } from '../index';
import { MAX_EXPRESSION_LENGTH, MAX_NESTING_DEPTH } from '../limits';
import { run } from './fixtures';

/** Compact S-expression of an AST, for precedence tests. */
function sexpr(node: FormulaNode): string {
  switch (node.kind) {
    case 'number':
      return String(node.value);
    case 'string':
      return JSON.stringify(node.value);
    case 'boolean':
      return String(node.value);
    case 'ident':
      return node.name;
    case 'prop':
      return `prop:${node.name}`;
    case 'list':
      return `[${node.items.map(sexpr).join(' ')}]`;
    case 'unary':
      return `(${node.op} ${sexpr(node.operand)})`;
    case 'binary':
      return `(${node.op} ${sexpr(node.left)} ${sexpr(node.right)})`;
    case 'conditional':
      return `(? ${sexpr(node.test)} ${sexpr(node.consequent)} ${sexpr(node.alternate)})`;
    case 'call':
      return `(${node.method ? '.' : ''}${node.name} ${node.args.map(sexpr).join(' ')})`.replace(/ \)$/, ')');
    case 'let':
      return `(let ${node.bindings.map((b) => `${b.name}=${sexpr(b.value)}`).join(' ')} ${sexpr(node.body)})`;
  }
}

function parse(src: string): string {
  const r = parseFormula(src);
  if (!r.ast) throw new Error(r.errors[0].message);
  return sexpr(r.ast);
}

function parseError(src: string): { message: string; slice: string } {
  const r = parseFormula(src);
  if (r.ast) throw new Error(`expected a parse error for ${src}`);
  const e = r.errors[0];
  return { message: e.message, slice: src.slice(e.start, e.end) };
}

describe('lexer', () => {
  it.each([
    ['42', 42],
    ['1.5', 1.5],
    ['.5', 0.5],
    ['1e3', 1000],
    ['2.5E-2', 0.025],
    ['1e+2', 100],
  ])('number %s', (src, value) => {
    const [tok] = tokenize(src).tokens;
    expect(tok.kind).toBe('number');
    expect(tok.num).toBe(value);
  });

  it.each([
    ['"hello"', 'hello'],
    ["'single'", 'single'],
    ['"a\\"b"', 'a"b'],
    ['"line\\nbreak"', 'line\nbreak'],
    ['"tab\\there"', 'tab\there'],
    ['"back\\\\slash"', 'back\\slash'],
    ['"\\u00e9"', 'é'],
    ['\u201csmart\u201d', 'smart'],
  ])('string %s', (src, value) => {
    const [tok] = tokenize(src).tokens;
    expect(tok.kind).toBe('string');
    expect(tok.value).toBe(value);
  });

  it('records offsets for every token', () => {
    const { tokens } = tokenize('a + "b"');
    expect(tokens.map((t) => [t.kind, t.start, t.end])).toEqual([
      ['ident', 0, 1],
      ['punct', 2, 3],
      ['string', 4, 7],
      ['eof', 7, 7],
    ]);
  });

  it('recognises keywords and two-character operators', () => {
    const kinds = tokenize('true and not x != y && z || w >= 1 <= 2 == 3').tokens.map((t) => t.value);
    expect(kinds).toEqual(['true', 'and', 'not', 'x', '!=', 'y', '&&', 'z', '||', 'w', '>=', '1', '<=', '2', '==', '3', '']);
  });

  it('accepts unicode identifiers', () => {
    expect(tokenize('Café + 日付').tokens.map((t) => t.kind)).toEqual(['ident', 'punct', 'ident', 'eof']);
  });

  it('skips block comments', () => {
    expect(tokenize('1 /* note */ + 2').tokens.map((t) => t.value)).toEqual(['1', '+', '2', '']);
  });

  it('maps ≠ ≤ ≥ to operators', () => {
    expect(tokenize('1 ≠ 2 ≤ 3 ≥ 4').tokens.map((t) => t.value)).toEqual(['1', '!=', '2', '<=', '3', '>=', '4', '']);
  });

  it.each([
    ['"open', 'Unterminated text'],
    ['1 /* open', 'Unterminated comment'],
    ['1 # 2', 'Unexpected character "#"'],
    ['12abc', 'Invalid number'],
    ['"\\u12"', 'Invalid \\u escape'],
  ])('lex error in %s', (src, message) => {
    expect(tokenize(src).error?.message).toContain(message);
  });
});

describe('parser precedence', () => {
  it.each([
    ['1 + 2 * 3', '(+ 1 (* 2 3))'],
    ['(1 + 2) * 3', '(* (+ 1 2) 3)'],
    ['1 - 2 - 3', '(- (- 1 2) 3)'],
    ['8 / 4 / 2', '(/ (/ 8 4) 2)'],
    ['2 ^ 3 ^ 2', '(^ 2 (^ 3 2))'],
    ['-2 ^ 2', '(- (^ 2 2))'],
    ['2 * -3', '(* 2 (- 3))'],
    ['1 + 2 > 2 * 1', '(> (+ 1 2) (* 2 1))'],
    ['a == b and c != d', '(and (== a b) (!= c d))'],
    ['a or b and c', '(or a (and b c))'],
    ['a || b && c', '(or a (and b c))'],
    ['not a == b', '(not (== a b))'],
    ['not a and b', '(and (not a) b)'],
    ['!a == b', '(== (not a) b)'],
    ['a ? b : c ? d : e', '(? a b (? c d e))'],
    ['a or b ? 1 : 2', '(? (or a b) 1 2)'],
    ['a ? b ? 1 : 2 : 3', '(? a (? b 1 2) 3)'],
    ['1 < 2 == true', '(== (< 1 2) true)'],
    ['5 % 3 * 2', '(* (% 5 3) 2)'],
    ['x.f(1).g()', '(.g (.f x 1))'],
    ['-x.abs()', '(- (.abs x))'],
    ['2.pow(3)', '(.pow 2 3)'],
    ['[1, 2].length', '(.length [1 2])'],
  ])('%s', (src, expected) => {
    expect(parse(src)).toBe(expected);
  });
});

describe('parser forms', () => {
  it('parses lists, including empty and trailing commas', () => {
    expect(parse('[]')).toBe('[]');
    expect(parse('[1, "a", true,]')).toBe('[1 "a" true]');
    expect(parse('[[1], [2, 3]]')).toBe('[[1] [2 3]]');
  });

  it('turns prop("X") into a prop node with the name range', () => {
    const r = parseFormula('prop("Due date") + 1');
    expect(r.ast?.kind).toBe('binary');
    const left = (r.ast as Extract<FormulaNode, { kind: 'binary' }>).left;
    expect(left).toMatchObject({ kind: 'prop', name: 'Due date', start: 0, end: 16, nameStart: 5, nameEnd: 15 });
  });

  it('parses let and lets into let nodes', () => {
    expect(parse('let(x, 2, x * x)')).toBe('(let x=2 (* x x))');
    expect(parse('lets(a, 1, b, a + 1, a + b)')).toBe('(let a=1 b=(+ a 1) (+ a b))');
  });

  it('treats and/or/not followed by "(" as function calls', () => {
    expect(parse('and(a, b)')).toBe('(and a b)');
    expect(parse('or(a, b, c)')).toBe('(or a b c)');
    expect(parse('not(a)')).toBe('(not a)');
  });

  it('parses method calls with the receiver as the first argument', () => {
    const r = parseFormula('prop("Due").dateAdd(1, "days")');
    expect(r.ast).toMatchObject({ kind: 'call', name: 'dateAdd', method: true, start: 0, end: 30 });
    expect((r.ast as Extract<FormulaNode, { kind: 'call' }>).args.map((a) => a.kind)).toEqual(['prop', 'number', 'string']);
  });

  it('allows a method without parentheses', () => {
    expect(parse('"abc".upper')).toBe('(.upper "abc")');
  });

  it('widens parenthesised ranges', () => {
    const r = parseFormula('(1 + 2)');
    expect(r.ast).toMatchObject({ start: 0, end: 7 });
  });

  it('gives every node a source range', () => {
    const src = 'if(prop("A") > 1, [1, 2].map(current * index), let(x, 1, x))';
    const check = (n: FormulaNode): void => {
      expect(n.start).toBeGreaterThanOrEqual(0);
      expect(n.end).toBeGreaterThan(n.start);
      expect(n.end).toBeLessThanOrEqual(src.length);
      const kids: FormulaNode[] =
        n.kind === 'call' ? n.args : n.kind === 'list' ? n.items : n.kind === 'binary' ? [n.left, n.right] : n.kind === 'let' ? [...n.bindings.map((b) => b.value), n.body] : [];
      kids.forEach(check);
    };
    check(parseFormula(src).ast as FormulaNode);
  });

  it('handles whitespace and newlines', () => {
    expect(run('\n  1 +\n\t2  \n')).toBe(3);
  });
});

describe('parse errors', () => {
  it.each([
    ['', 'Formula is empty', ''],
    ['1 +', 'Formula ended unexpectedly', ''],
    ['(1 + 2', 'Expected ")"', ''],
    ['[1, 2', 'Expected "]"', ''],
    ['f(1, 2', 'Expected ")"', ''],
    ['1 2', 'Unexpected number 2', '2'],
    ['a = 1', 'Use "==" to compare values', '='],
    ['1 ? 2', 'Expected ":"', ''],
    ['prop(1)', 'prop() takes one property name in quotes', 'prop(1)'],
    ['prop("a", "b")', 'prop() takes one property name in quotes', 'prop("a", "b")'],
    ['let(x, 1)', 'let() takes a name, a value and an expression', 'let(x, 1)'],
    ['lets(a, 1, b, 2)', 'lets() takes name/value pairs', 'lets(a, 1, b, 2)'],
    ['let("x", 1, 2)', 'Variable names must be plain words', '"x"'],
    ['let(current, 1, 2)', '"current" is reserved', 'current'],
    ['x.(1)', 'Expected a function name after "."', '('],
    ['(1)(2)', 'Only functions can be called', '('],
    ['and', 'needs a value on its left', 'and'],
    ['1 + * 2', 'Unexpected "*"', '*'],
    ['x.prop("A")', 'prop() cannot be used as a method', 'prop'],
  ])('%j → %s', (src, message, slice) => {
    const e = parseError(src);
    expect(e.message).toContain(message);
    if (slice) expect(e.slice).toBe(slice);
  });

  it('rejects expressions that are too long', () => {
    expect(parseError('1+'.repeat(MAX_EXPRESSION_LENGTH)).message).toContain('too long');
  });

  it('rejects nesting deeper than the limit without overflowing the stack', () => {
    const deep = '('.repeat(MAX_NESTING_DEPTH + 5) + '1' + ')'.repeat(MAX_NESTING_DEPTH + 5);
    expect(parseError(deep).message).toContain('nested too deeply');
    const deepUnary = '-'.repeat(5000) + '1';
    expect(parseError(deepUnary).message).toContain('nested too deeply');
  });

  it('accepts nesting just within the limit', () => {
    const ok = '('.repeat(MAX_NESTING_DEPTH - 2) + '1' + ')'.repeat(MAX_NESTING_DEPTH - 2);
    expect(parseFormula(ok).errors).toEqual([]);
  });

  it('never throws for garbage input', () => {
    for (const src of ['))))', ',,,', '...', '"', '[[[', '?:', '1..2', 'a.b.c.', '\u0000']) {
      expect(() => parseFormula(src)).not.toThrow();
    }
  });
});
