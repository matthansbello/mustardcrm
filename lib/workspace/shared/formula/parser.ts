/**
 * Pratt parser for the formula language.
 *
 * Precedence, loosest first:
 *   1. `c ? a : b`            (right-associative)
 *   2. `or`  `||`
 *   3. `and` `&&`
 *   4. `not x`                (prefix keyword: `not a == b` is `not (a == b)`)
 *   5. `==` `!=`
 *   6. `<` `<=` `>` `>=`
 *   7. `+` `-`
 *   8. `*` `/` `%`
 *   9. unary `-x` `+x` `!x`
 *  10. `^`                    (right-associative; `-2^2` is `-(2^2)` = -4)
 *  11. calls `f(x)` and methods `x.f(y)` / `x.f`
 *
 * `and(...)`, `or(...)` and `not(...)` written with a parenthesis directly after the
 * keyword are function calls. `prop("Name")`, `let(...)` and `lets(...)` are recognised
 * here and become dedicated nodes.
 */
import type { BinaryOp, CallNode, FormulaError, FormulaNode, LetBinding } from './ast';
import { tokenize, type Token } from './lexer';
import { MAX_EXPRESSION_LENGTH, MAX_NESTING_DEPTH } from './limits';

export interface ParseResult {
  ast: FormulaNode | null;
  errors: FormulaError[];
}

class ParseError extends Error {
  constructor(
    message: string,
    readonly start: number,
    readonly end: number,
  ) {
    super(message);
  }
}

const BP = {
  ternary: 10,
  or: 20,
  and: 30,
  not: 35,
  equality: 40,
  comparison: 50,
  additive: 60,
  multiplicative: 70,
  unary: 80,
  power: 90,
  postfix: 100,
} as const;

function infixInfo(tok: Token): { op: BinaryOp | '?' | 'call' | '.'; lbp: number; rightAssoc?: boolean } | null {
  if (tok.kind === 'keyword') {
    if (tok.value === 'and') return { op: 'and', lbp: BP.and };
    if (tok.value === 'or') return { op: 'or', lbp: BP.or };
    return null;
  }
  if (tok.kind !== 'punct') return null;
  switch (tok.value) {
    case '?':
      return { op: '?', lbp: BP.ternary, rightAssoc: true };
    case '||':
      return { op: 'or', lbp: BP.or };
    case '&&':
      return { op: 'and', lbp: BP.and };
    case '==':
    case '!=':
      return { op: tok.value, lbp: BP.equality };
    case '<':
    case '<=':
    case '>':
    case '>=':
      return { op: tok.value, lbp: BP.comparison };
    case '+':
    case '-':
      return { op: tok.value, lbp: BP.additive };
    case '*':
    case '/':
    case '%':
      return { op: tok.value, lbp: BP.multiplicative };
    case '^':
      return { op: '^', lbp: BP.power, rightAssoc: true };
    case '(':
      return { op: 'call', lbp: BP.postfix };
    case '.':
      return { op: '.', lbp: BP.postfix };
    default:
      return null;
  }
}

class Parser {
  private pos = 0;
  private depth = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(offset = 0): Token {
    return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)];
  }

  private next(): Token {
    const t = this.peek();
    if (this.pos < this.tokens.length - 1) this.pos++;
    return t;
  }

  private isPunct(value: string, tok: Token = this.peek()): boolean {
    return tok.kind === 'punct' && tok.value === value;
  }

  private expectPunct(value: string, context: string): Token {
    const tok = this.peek();
    if (!this.isPunct(value, tok)) {
      throw new ParseError(`Expected "${value}" ${context}${describe(tok)}`, tok.start, tok.end);
    }
    return this.next();
  }

  parseAll(): FormulaNode {
    if (this.peek().kind === 'eof') throw new ParseError('Formula is empty', 0, 0);
    const node = this.parseExpression(0);
    const tok = this.peek();
    if (tok.kind !== 'eof') {
      if (this.isPunct('=', tok)) throw new ParseError('Use "==" to compare values', tok.start, tok.end);
      throw new ParseError(`Unexpected ${describeToken(tok)}`, tok.start, tok.end);
    }
    return node;
  }

  private parseExpression(minBp: number): FormulaNode {
    if (++this.depth > MAX_NESTING_DEPTH) {
      const tok = this.peek();
      throw new ParseError('Formula is nested too deeply', tok.start, tok.end);
    }
    try {
      let left = this.parsePrefix();
      for (;;) {
        const tok = this.peek();
        const info = infixInfo(tok);
        if (!info || info.lbp <= minBp) break;
        if (info.op === 'call') {
          throw new ParseError('Only functions can be called; put the function name before "("', tok.start, tok.end);
        }
        if (info.op === '.') {
          left = this.parseMethod(left);
          continue;
        }
        this.next();
        if (info.op === '?') {
          const consequent = this.parseExpression(0);
          this.expectPunct(':', 'in "condition ? then : else"');
          const alternate = this.parseExpression(info.lbp - 1);
          left = { kind: 'conditional', test: left, consequent, alternate, start: left.start, end: alternate.end };
          continue;
        }
        const right = this.parseExpression(info.rightAssoc ? info.lbp - 1 : info.lbp);
        left = { kind: 'binary', op: info.op, left, right, start: left.start, end: right.end };
      }
      return left;
    } finally {
      this.depth--;
    }
  }

  private parsePrefix(): FormulaNode {
    const tok = this.next();
    switch (tok.kind) {
      case 'number':
        return { kind: 'number', value: tok.num ?? Number(tok.value), start: tok.start, end: tok.end };
      case 'string':
        return { kind: 'string', value: tok.value, start: tok.start, end: tok.end };
      case 'keyword': {
        if (tok.value === 'true' || tok.value === 'false') {
          return { kind: 'boolean', value: tok.value === 'true', start: tok.start, end: tok.end };
        }
        if (this.isPunct('(')) return this.parseCall(tok);
        if (tok.value === 'not') {
          const operand = this.parseExpression(BP.not);
          return { kind: 'unary', op: 'not', operand, start: tok.start, end: operand.end };
        }
        throw new ParseError(`"${tok.value}" needs a value on its left`, tok.start, tok.end);
      }
      case 'ident':
        if (this.isPunct('(')) return this.parseCall(tok);
        return { kind: 'ident', name: tok.value, start: tok.start, end: tok.end };
      case 'punct':
        switch (tok.value) {
          case '(': {
            const inner = this.parseExpression(0);
            const close = this.expectPunct(')', 'to close "("');
            // Keep the inner node but widen its range to include the parentheses.
            return { ...inner, start: tok.start, end: close.end };
          }
          case '[':
            return this.parseList(tok);
          case '-':
          case '+':
          case '!': {
            const operand = this.parseExpression(BP.unary);
            const op = tok.value === '!' ? 'not' : tok.value;
            return { kind: 'unary', op, operand, start: tok.start, end: operand.end };
          }
          default:
            break;
        }
        throw new ParseError(`Unexpected ${describeToken(tok)}`, tok.start, tok.end);
      case 'eof':
      default:
        throw new ParseError('Formula ended unexpectedly', tok.start, tok.end);
    }
  }

  private parseList(open: Token): FormulaNode {
    const items: FormulaNode[] = [];
    if (!this.isPunct(']')) {
      for (;;) {
        items.push(this.parseExpression(0));
        if (this.isPunct(',')) {
          this.next();
          if (this.isPunct(']')) break; // trailing comma
          continue;
        }
        break;
      }
    }
    const close = this.expectPunct(']', 'to close the list');
    return { kind: 'list', items, start: open.start, end: close.end };
  }

  private parseArgs(): { args: FormulaNode[]; end: number } {
    this.expectPunct('(', 'to start the arguments');
    const args: FormulaNode[] = [];
    if (!this.isPunct(')')) {
      for (;;) {
        args.push(this.parseExpression(0));
        if (this.isPunct(',')) {
          this.next();
          continue;
        }
        break;
      }
    }
    const close = this.expectPunct(')', 'to close the function call');
    return { args, end: close.end };
  }

  private parseCall(nameTok: Token): FormulaNode {
    const { args, end } = this.parseArgs();
    const call: CallNode = {
      kind: 'call',
      name: nameTok.value,
      nameStart: nameTok.start,
      nameEnd: nameTok.end,
      args,
      method: false,
      start: nameTok.start,
      end,
    };
    return specialForm(call);
  }

  private parseMethod(receiver: FormulaNode): FormulaNode {
    this.next(); // '.'
    const nameTok = this.next();
    if (nameTok.kind !== 'ident' && nameTok.kind !== 'keyword') {
      throw new ParseError(`Expected a function name after "."${describe(nameTok)}`, nameTok.start, nameTok.end);
    }
    let args: FormulaNode[] = [];
    let end = nameTok.end;
    if (this.isPunct('(')) ({ args, end } = this.parseArgs());
    const call: CallNode = {
      kind: 'call',
      name: nameTok.value,
      nameStart: nameTok.start,
      nameEnd: nameTok.end,
      args: [receiver, ...args],
      method: true,
      start: receiver.start,
      end,
    };
    return specialForm(call);
  }
}

/** Turns `prop("X")`, `let(...)` and `lets(...)` calls into dedicated nodes. */
function specialForm(call: CallNode): FormulaNode {
  switch (call.name) {
    case 'prop': {
      if (call.method) throw new ParseError('prop() cannot be used as a method', call.nameStart, call.nameEnd);
      const [arg] = call.args;
      if (call.args.length !== 1 || arg.kind !== 'string') {
        throw new ParseError('prop() takes one property name in quotes, e.g. prop("Status")', call.start, call.end);
      }
      return { kind: 'prop', name: arg.value, nameStart: arg.start, nameEnd: arg.end, start: call.start, end: call.end };
    }
    case 'let':
    case 'lets': {
      if (call.method) throw new ParseError(`${call.name}() cannot be used as a method`, call.nameStart, call.nameEnd);
      const n = call.args.length;
      if (call.name === 'let' ? n !== 3 : n < 3 || n % 2 === 0) {
        throw new ParseError(
          call.name === 'let'
            ? 'let() takes a name, a value and an expression: let(x, 1, x + 1)'
            : 'lets() takes name/value pairs and an expression: lets(a, 1, b, 2, a + b)',
          call.start,
          call.end,
        );
      }
      const bindings: LetBinding[] = [];
      for (let i = 0; i < n - 1; i += 2) {
        const nameNode = call.args[i];
        if (nameNode.kind !== 'ident') {
          throw new ParseError('Variable names must be plain words (letters, digits, _)', nameNode.start, nameNode.end);
        }
        if (nameNode.name === 'current' || nameNode.name === 'index') {
          throw new ParseError(`"${nameNode.name}" is reserved for list functions`, nameNode.start, nameNode.end);
        }
        bindings.push({ name: nameNode.name, value: call.args[i + 1], start: nameNode.start, end: nameNode.end });
      }
      return { kind: 'let', bindings, body: call.args[n - 1], start: call.start, end: call.end };
    }
    default:
      return call;
  }
}

function describeToken(tok: Token): string {
  switch (tok.kind) {
    case 'eof':
      return 'end of formula';
    case 'string':
      return 'text';
    case 'number':
      return `number ${tok.value}`;
    default:
      return `"${tok.value}"`;
  }
}

function describe(tok: Token): string {
  return tok.kind === 'eof' ? ' but the formula ended' : ` but found ${describeToken(tok)}`;
}

/** Parses an expression into an AST. Never throws. */
export function parseFormula(source: string): ParseResult {
  if (typeof source !== 'string') return { ast: null, errors: [{ message: 'Formula must be text', start: 0, end: 0 }] };
  if (source.length > MAX_EXPRESSION_LENGTH) {
    return {
      ast: null,
      errors: [{ message: `Formula is too long (max ${MAX_EXPRESSION_LENGTH} characters)`, start: 0, end: source.length }],
    };
  }
  const { tokens, error } = tokenize(source);
  if (error) return { ast: null, errors: [error] };
  try {
    return { ast: new Parser(tokens).parseAll(), errors: [] };
  } catch (e) {
    if (e instanceof ParseError) return { ast: null, errors: [{ message: e.message, start: e.start, end: e.end }] };
    if (e instanceof RangeError) {
      return { ast: null, errors: [{ message: 'Formula is nested too deeply', start: 0, end: source.length }] };
    }
    return { ast: null, errors: [{ message: e instanceof Error ? e.message : 'Could not parse formula', start: 0, end: source.length }] };
  }
}
