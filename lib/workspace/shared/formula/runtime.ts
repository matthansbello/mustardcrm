/**
 * Evaluation environment, runtime helpers and operator semantics shared by the evaluator
 * and the function library.
 *
 * Empty-value rules (documented in index.ts):
 *  - arithmetic (`- * / % ^`, math functions, date functions) propagates empty: if an
 *    operand is empty the result is empty;
 *  - `+` joins text when either side is text (empty joins as ''), else behaves like the
 *    other arithmetic operators;
 *  - text functions treat empty as '', list functions treat empty as [];
 *  - `<`, `<=`, `>`, `>=` are false when either side is empty; `==` compares deeply and
 *    `empty == empty` is true;
 *  - non-finite results (division by zero, sqrt(-1), overflow) are empty.
 */
import type { PropertyDef, RowRecord } from '../types';
import type { BinaryOp } from './ast';
import { FormulaRuntimeError, MAX_LIST_SIZE, MAX_STEPS, MAX_TEXT_LENGTH } from './limits';
import { T, fits, typeToString, type FType, type ScalarKind } from './ftypes';
import {
  compareValues,
  formulaValueToPropertyText,
  isDate,
  runtimeType,
  valuesEqual,
  type FormulaDate,
  type FormulaValue,
} from './values';

/** Everything a formula can see while it runs. */
export interface FormulaEnv {
  row: RowRecord;
  schema: Record<string, PropertyDef>;
  /** "Now" for now()/today(). */
  now: Date;
  /** IANA zone for every calendar computation (default Africa/Lagos). */
  timezone: string;
  userName?: (uid: string) => string;
  userEmail?: (uid: string) => string;
  pageTitle?: (pageId: string) => string;
  /**
   * Value of a computed property of this row (another formula or a rollup), for dependency
   * chains. Return `undefined` when unknown: formulas are then evaluated on demand and
   * rollups are empty. Accepts FormulaValues or cached `page.computed` shapes.
   */
  computed?: (propertyId: string) => unknown;
}

/** Per-evaluation state handed to every node and function implementation. */
export interface Runtime {
  readonly env: FormulaEnv;
  /** Valid IANA zone. */
  readonly tz: string;
  /** Counts evaluation work; throws when MAX_STEPS is exceeded. */
  tick(steps?: number): void;
  /** Display text of a value (dates in `tz`, people/pages through the env resolvers). */
  text(v: FormulaValue): string;
  /** Formula property ids being evaluated (runtime cycle guard). */
  readonly stack: string[];
}

export function createRuntime(env: FormulaEnv, tz: string): Runtime {
  let steps = 0;
  return {
    env,
    tz,
    stack: [],
    tick(n = 1) {
      steps += n;
      if (steps > MAX_STEPS) throw new FormulaRuntimeError(`Formula is doing too much work (over ${MAX_STEPS.toLocaleString('en-US')} steps)`);
    },
    text(v) {
      return formulaValueToPropertyText(v, { timezone: tz, userName: env.userName, pageTitle: env.pageTitle });
    },
  };
}

// --- Runtime coercion ------------------------------------------------------------------

function describe(v: FormulaValue): string {
  return runtimeType(v);
}

export function fail(message: string): never {
  throw new FormulaRuntimeError(message);
}

/** Number or empty; anything else is a runtime type error. */
export function numArg(v: FormulaValue, fn: string): number | null {
  if (v === null) return null;
  if (typeof v === 'number') return v;
  return fail(`${fn}() expects a number but got ${describe(v)}`);
}

/** Text of a value for text functions: empty → '', numbers/booleans/dates → display text. */
export function textArg(v: FormulaValue, rt: Runtime, fn: string): string {
  if (v === null) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return fail(`${fn}() expects text but got a list`);
  return rt.text(v);
}

export function listArg(v: FormulaValue, fn: string): FormulaValue[] {
  if (v === null) return [];
  if (Array.isArray(v)) return v;
  return fail(`${fn}() expects a list but got ${describe(v)}`);
}

export function dateArg(v: FormulaValue, fn: string): FormulaDate | null {
  if (v === null) return null;
  if (isDate(v)) return v;
  return fail(`${fn}() expects a date but got ${describe(v)}`);
}

/** Truthiness for conditions: booleans as is; empty, 0, '' and [] are false. */
export function truthy(v: FormulaValue): boolean {
  if (typeof v === 'boolean') return v;
  if (v === null) return false;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v !== '';
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

/** Non-finite numbers become empty. */
export function finite(n: number): number | null {
  return Number.isFinite(n) ? (Object.is(n, -0) ? 0 : n) : null;
}

export function checkList<V extends FormulaValue[]>(list: V): V {
  if (list.length > MAX_LIST_SIZE) fail(`List is too long (max ${MAX_LIST_SIZE.toLocaleString('en-US')} items)`);
  return list;
}

export function checkText(s: string): string {
  if (s.length > MAX_TEXT_LENGTH) fail(`Text is too long (max ${MAX_TEXT_LENGTH.toLocaleString('en-US')} characters)`);
  return s;
}

// --- Operators -------------------------------------------------------------------------

const ARITH_NAMES: Record<string, string> = {
  '+': 'add',
  '-': 'subtract',
  '*': 'multiply',
  '/': 'divide',
  '%': 'mod',
  '^': 'pow',
};

export function evalBinary(op: BinaryOp, a: FormulaValue, b: FormulaValue, rt: Runtime): FormulaValue {
  switch (op) {
    case '+': {
      if (typeof a === 'string' || typeof b === 'string') {
        if (Array.isArray(a) || Array.isArray(b)) fail('Cannot add a list to text; use join() first');
        return checkText(rt.text(a) + rt.text(b));
      }
      if (a === null || b === null) return null;
      if (typeof a === 'number' && typeof b === 'number') return finite(a + b);
      return fail(`Cannot add ${describe(a)} and ${describe(b)}`);
    }
    case '-':
    case '*':
    case '/':
    case '%':
    case '^': {
      const x = numArg(a, ARITH_NAMES[op]);
      const y = numArg(b, ARITH_NAMES[op]);
      if (x === null || y === null) return null;
      switch (op) {
        case '-':
          return finite(x - y);
        case '*':
          return finite(x * y);
        case '/':
          return y === 0 ? null : finite(x / y);
        case '%':
          return y === 0 ? null : finite(x % y);
        default:
          return finite(Math.pow(x, y));
      }
    }
    case '==':
      return valuesEqual(a, b);
    case '!=':
      return !valuesEqual(a, b);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      if (a === null || b === null) return false;
      const ta = runtimeType(a);
      if (ta !== runtimeType(b)) return fail(`Cannot compare ${ta} with ${runtimeType(b)}`);
      if (ta === 'list' || ta === 'person' || ta === 'page') return fail(`Cannot order ${ta} values`);
      const c = compareValues(a, b);
      return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
    }
    case 'and':
      return truthy(a) && truthy(b);
    case 'or':
      return truthy(a) || truthy(b);
    default:
      return fail(`Unknown operator ${String(op)}`);
  }
}

/** Static result of a binary operator, or the operand(s) at fault. */
export interface BinaryCheck {
  type: FType;
  error?: { message: string; side: 'left' | 'right' | 'both' };
}

const ORDERABLE: readonly ScalarKind[] = ['number', 'text', 'date', 'boolean'];

export function checkBinary(op: BinaryOp, l: FType, r: FType): BinaryCheck {
  const loose = (t: FType) => t.kind === 'any' || t.kind === 'empty';
  switch (op) {
    case '+': {
      if (l.kind === 'list' || r.kind === 'list') {
        const side = l.kind === 'list' && r.kind === 'list' ? 'both' : l.kind === 'list' ? 'left' : 'right';
        return { type: T.any, error: { message: 'Cannot use + with a list; use concat() or join()', side } };
      }
      if (l.kind === 'text' || r.kind === 'text') return { type: T.text };
      if (l.kind === 'any' || r.kind === 'any') return { type: T.any };
      if (fits(l, 'number') && fits(r, 'number')) return { type: T.number };
      const side = fits(l, 'number') ? 'right' : fits(r, 'number') ? 'left' : 'both';
      return {
        type: T.any,
        error: { message: `Cannot add ${typeToString(l)} and ${typeToString(r)}`, side },
      };
    }
    case '-':
    case '*':
    case '/':
    case '%':
    case '^': {
      const lok = fits(l, 'number');
      const rok = fits(r, 'number');
      if (lok && rok) return { type: T.number };
      const bad = !lok && !rok ? 'both' : !lok ? 'left' : 'right';
      const t = !lok ? l : r;
      return { type: T.number, error: { message: `"${op}" needs numbers but got ${typeToString(t)}`, side: bad } };
    }
    case '==':
    case '!=':
      return { type: T.boolean };
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const ok = (t: FType) => loose(t) || ORDERABLE.includes(t.kind as ScalarKind);
      if (!ok(l)) return { type: T.boolean, error: { message: `Cannot compare ${typeToString(l)} values with "${op}"`, side: 'left' } };
      if (!ok(r)) return { type: T.boolean, error: { message: `Cannot compare ${typeToString(r)} values with "${op}"`, side: 'right' } };
      if (!loose(l) && !loose(r) && l.kind !== r.kind) {
        return { type: T.boolean, error: { message: `Cannot compare ${typeToString(l)} with ${typeToString(r)}`, side: 'both' } };
      }
      return { type: T.boolean };
    }
    case 'and':
    case 'or': {
      const lok = fits(l, 'boolean');
      const rok = fits(r, 'boolean');
      if (lok && rok) return { type: T.boolean };
      const t = !lok ? l : r;
      return {
        type: T.boolean,
        error: { message: `"${op}" needs true/false values but got ${typeToString(t)}`, side: !lok && !rok ? 'both' : !lok ? 'left' : 'right' },
      };
    }
    default:
      return { type: T.any };
  }
}

