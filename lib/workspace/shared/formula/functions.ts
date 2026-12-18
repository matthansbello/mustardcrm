/**
 * The formula function library: static signatures (for the checker and the editor's
 * autocomplete / inline docs) together with runtime implementations.
 *
 * Every function can also be called with method syntax: `x.f(a)` is `f(x, a)`.
 */
import type { CallNode, FormulaNode, SourceRange } from './ast';
import { T, elementType, fits, listOf, typeToString, unify, type FType, type ScalarKind } from './ftypes';
import { MAX_LIST_SIZE, MAX_TEXT_LENGTH } from './limits';
import { guardedRegExp, validatePattern } from './regex';
import {
  checkBinary,
  checkList,
  checkText,
  dateArg,
  evalBinary,
  fail,
  finite,
  listArg,
  numArg,
  textArg,
  truthy,
  type Runtime,
} from './runtime';
import {
  addUnits,
  diffUnits,
  formatWithTokens,
  isoWeek,
  isTimeUnit,
  normalizeUnit,
  parseIsoDate,
  startOfDay,
  zonedParts,
  DATE_UNITS,
  type DateUnit,
} from './time';
import {
  compareValues,
  isDate,
  isEmpty,
  isPage,
  isPerson,
  makeDate,
  valueKey,
  valuesEqual,
  type FormulaDate,
  type FormulaValue,
} from './values';

export type FunctionCategory = 'logic' | 'math' | 'text' | 'date' | 'list' | 'people';

export type ParamKind = ScalarKind | 'list' | 'list<number>' | 'list<text>';

export interface ParamSpec {
  name: string;
  type: ParamKind | readonly ParamKind[];
  optional?: boolean;
  /** Accepts any number of further arguments of this type (always last). */
  rest?: boolean;
  /** Evaluated once per list item with `current` and `index` bound. */
  lambda?: boolean;
}

/** What a custom static check sees. */
export interface CheckContext {
  node: CallNode;
  args: FormulaNode[];
  types: FType[];
  error(message: string, range?: SourceRange): void;
}

export type Thunk = () => FormulaValue;
export type LambdaFn = (item: FormulaValue, index: number) => FormulaValue;

export interface FunctionDef {
  name: string;
  category: FunctionCategory;
  /** Human signature for the editor, e.g. `round(number, places?) → number`. */
  signature: string;
  description: string;
  example: string;
  params: readonly ParamSpec[];
  returns: FType | ((types: FType[], ctx: CheckContext) => FType);
  /** Extra static checks beyond parameter types. */
  validate?: (ctx: CheckContext) => void;
  /** Arguments evaluated before the call. */
  eager?: (args: FormulaValue[], rt: Runtime) => FormulaValue;
  /** Arguments evaluated on demand (short-circuit / conditional functions). */
  lazy?: (args: Thunk[], rt: Runtime) => FormulaValue;
  /** First argument is a list, the lambda parameter is evaluated per item. */
  lambda?: (list: FormulaValue[], fn: LambdaFn | null, rest: FormulaValue[], rt: Runtime) => FormulaValue;
  /** Uses the current time (now/today): results change without the row changing. */
  timeDependent?: boolean;
}

/** Public metadata for autocomplete and inline docs. */
export interface FormulaFunctionInfo {
  name: string;
  category: FunctionCategory;
  signature: string;
  description: string;
  example: string;
  minArgs: number;
  maxArgs: number;
}

export function minArgs(def: Pick<FunctionDef, 'params'>): number {
  return def.params.filter((p) => !p.optional && !p.rest).length;
}

export function maxArgs(def: Pick<FunctionDef, 'params'>): number {
  return def.params.some((p) => p.rest) ? Infinity : def.params.length;
}

/** Whether static type `t` is acceptable for parameter kind(s) `kind`. */
export function acceptsType(t: FType, kind: ParamKind | readonly ParamKind[]): boolean {
  const kinds: readonly ParamKind[] = typeof kind === 'string' ? [kind] : kind;
  if (t.kind === 'any' || t.kind === 'empty') return true;
  return kinds.some((k) => {
    if (k === 'any') return true;
    if (k === 'list<number>' || k === 'list<text>') {
      const el = elementType(t);
      return t.kind === 'list' && !!el && fits(el, k === 'list<number>' ? 'number' : 'text');
    }
    return t.kind === k;
  });
}

export function kindToString(kind: ParamKind | readonly ParamKind[]): string {
  const kinds: readonly ParamKind[] = typeof kind === 'string' ? [kind] : kind;
  return kinds.map((k) => (k === 'list<number>' ? 'list of numbers' : k === 'list<text>' ? 'list of text' : k)).join(' or ');
}

// --- Helpers ----------------------------------------------------------------------------

const first = (types: FType[]) => types[0] ?? T.any;
const elementOfFirst = (types: FType[]) => elementType(first(types)) ?? T.any;
const textOrList = (types: FType[]) => (first(types).kind === 'list' ? listOf(T.text) : T.text);

function math1(name: string, f: (x: number) => number, description: string, example: string): FunctionDef {
  return {
    name,
    category: 'math',
    signature: `${name}(number) → number`,
    description,
    example,
    params: [{ name: 'number', type: 'number' }],
    returns: T.number,
    eager: ([x]) => {
      const n = numArg(x, name);
      return n === null ? null : finite(f(n));
    },
  };
}

function binaryFn(name: string, op: '+' | '-' | '*' | '/' | '%' | '^', description: string, example: string): FunctionDef {
  return {
    name,
    category: 'math',
    signature: op === '+' ? `${name}(a, b) → number or text` : `${name}(number, number) → number`,
    description,
    example,
    params: [
      { name: 'a', type: op === '+' ? 'any' : 'number' },
      { name: 'b', type: op === '+' ? 'any' : 'number' },
    ],
    returns: (types) => checkBinary(op, types[0] ?? T.any, types[1] ?? T.any).type,
    validate:
      op === '+'
        ? (ctx) => {
            const r = checkBinary('+', ctx.types[0] ?? T.any, ctx.types[1] ?? T.any);
            if (r.error) ctx.error(`add(): ${r.error.message}`, ctx.node);
          }
        : undefined,
    eager: ([a, b], rt) => evalBinary(op, a, b, rt),
  };
}

/** Numbers from arguments that are numbers or lists of numbers (empties skipped). */
function collectNumbers(args: FormulaValue[], fn: string, rt: Runtime): number[] {
  const out: number[] = [];
  const add = (v: FormulaValue) => {
    if (v === null) return;
    if (Array.isArray(v)) {
      rt.tick(v.length);
      for (const item of v) add(item);
      return;
    }
    const n = numArg(v, fn);
    if (n !== null) out.push(n);
  };
  for (const a of args) add(a);
  return out;
}

function aggregate(name: string, f: (nums: number[]) => number | null, description: string, example: string, emptyResult: number | null = null): FunctionDef {
  return {
    name,
    category: 'math',
    signature: `${name}(number or list, ...) → number`,
    description,
    example,
    params: [{ name: 'values', type: ['number', 'list<number>'], rest: true }],
    validate: (ctx) => {
      if (ctx.args.length === 0) ctx.error(`${name}() needs at least one number or list`, ctx.node);
    },
    returns: T.number,
    eager: (args, rt) => {
      const nums = collectNumbers(args, name, rt);
      if (nums.length === 0) return emptyResult;
      const r = f(nums);
      return r === null ? null : finite(r);
    },
  };
}

/** Rounds half away from zero, avoiding binary floating-point artefacts (1.005 → 1.01). */
export function roundTo(n: number, places: number): number {
  const p = Math.max(-15, Math.min(15, Math.trunc(places)));
  const f = Math.pow(10, p);
  const shifted = Number((Math.abs(n) * f).toPrecision(15));
  return Number(((Math.sign(n) * Math.round(shifted)) / f).toPrecision(15));
}

function codePoints(s: string): string[] {
  return Array.from(s);
}

function sliceIndex(i: number | null, len: number, dflt: number): number {
  if (i === null) return dflt;
  const t = Math.trunc(i);
  return t < 0 ? Math.max(0, len + t) : Math.min(len, t);
}

function unitArg(v: FormulaValue, fn: string, rt: Runtime): DateUnit {
  const unit = normalizeUnit(textArg(v, rt, fn));
  if (!unit) return fail(`${fn}(): unknown unit "${textArg(v, rt, fn)}"; use one of ${DATE_UNITS.join(', ')}`);
  return unit;
}

function validateUnit(ctx: CheckContext, index: number): void {
  const arg = ctx.args[index];
  if (arg && arg.kind === 'string' && !normalizeUnit(arg.value)) {
    ctx.error(`Unknown unit "${arg.value}"; use one of ${DATE_UNITS.join(', ')}`, arg);
  }
}

function validatePatternArg(ctx: CheckContext, index: number): void {
  const arg = ctx.args[index];
  if (arg && arg.kind === 'string') {
    const problem = validatePattern(arg.value);
    if (problem) ctx.error(problem, arg);
  }
}

function shiftDate(d: FormulaDate, amount: number, unit: DateUnit, rt: Runtime, fn: string): FormulaDate {
  const start = addUnits(d.start, amount, unit, rt.tz);
  const end = d.end === null || d.end === undefined ? null : addUnits(d.end, amount, unit, rt.tz);
  if (start === null || (d.end !== null && d.end !== undefined && end === null)) fail(`${fn}(): date out of range`);
  return makeDate(start, d.time || isTimeUnit(unit), end);
}

function datePart(name: string, description: string, example: string, part: (d: FormulaDate, rt: Runtime) => number): FunctionDef {
  return {
    name,
    category: 'date',
    signature: `${name}(date) → number`,
    description,
    example,
    params: [{ name: 'date', type: 'date' }],
    returns: T.number,
    eager: ([v], rt) => {
      const d = dateArg(v, name);
      return d === null ? null : part(d, rt);
    },
  };
}

function personName(v: FormulaValue, rt: Runtime, fn: string): string {
  if (isPerson(v)) {
    const n = rt.env.userName?.(v.id);
    return n && n.trim() ? n : v.id;
  }
  if (isPage(v)) {
    const t = rt.env.pageTitle?.(v.id);
    return t && t.trim() ? t : v.id;
  }
  if (v === null) return '';
  return fail(`${fn}() expects a person or page but got ${Array.isArray(v) ? 'list' : typeof v === 'string' ? 'text' : typeof v}`);
}

function mapPeople(v: FormulaValue, rt: Runtime, one: (x: FormulaValue) => string): FormulaValue {
  if (Array.isArray(v)) {
    rt.tick(v.length);
    return v.map(one);
  }
  if (v === null) return '';
  return one(v);
}

function stableSort(list: FormulaValue[], keys: FormulaValue[], rt: Runtime): FormulaValue[] {
  rt.tick(Math.ceil(list.length * Math.log2(list.length + 1)));
  const idx = list.map((_, i) => i);
  idx.sort((a, b) => compareValues(keys[a], keys[b]) || a - b);
  return idx.map((i) => list[i]);
}

function lambdaReturnsBoolean(ctx: CheckContext): void {
  const t = ctx.types[1];
  if (t && !fits(t, 'boolean')) ctx.error(`The condition must be true or false, but it is ${typeToString(t)}`, ctx.args[1]);
}

const LIST_PARAM: ParamSpec = { name: 'list', type: 'list' };

// --- Library ------------------------------------------------------------------------------

const DEFS: FunctionDef[] = [
  // ---------------------------------------------------------------- Logic
  {
    name: 'if',
    category: 'logic',
    signature: 'if(condition, then, else) → value',
    description: 'Returns `then` when the condition is true, otherwise `else`. Only the chosen branch is evaluated.',
    example: 'if(prop("Done"), "✅", "⏳")',
    params: [
      { name: 'condition', type: 'boolean' },
      { name: 'then', type: 'any' },
      { name: 'else', type: 'any', optional: true },
    ],
    returns: (types) => unify(types[1] ?? T.empty, types[2] ?? T.empty),
    lazy: ([cond, a, b]) => (truthy(cond()) ? a() : b ? b() : null),
  },
  {
    name: 'ifs',
    category: 'logic',
    signature: 'ifs(condition1, value1, condition2, value2, ..., else) → value',
    description: 'Returns the value after the first true condition, or the final `else` value (empty when omitted).',
    example: 'ifs(prop("Score") >= 90, "A", prop("Score") >= 80, "B", "C")',
    params: [{ name: 'conditionsAndValues', type: 'any', rest: true }],
    validate: (ctx) => {
      if (ctx.args.length < 2) ctx.error('ifs() needs at least a condition and a value', ctx.node);
      for (let i = 0; i + 1 < ctx.args.length; i += 2) {
        if (!fits(ctx.types[i], 'boolean')) {
          ctx.error(`Condition must be true or false, but it is ${typeToString(ctx.types[i])}`, ctx.args[i]);
        }
      }
    },
    returns: (types) => {
      let t: FType = T.empty;
      for (let i = 1; i < types.length; i += 2) t = unify(t, types[i]);
      if (types.length % 2 === 1) t = unify(t, types[types.length - 1]);
      return t;
    },
    lazy: (args) => {
      let i = 0;
      for (; i + 1 < args.length; i += 2) if (truthy(args[i]())) return args[i + 1]();
      return i < args.length ? args[i]() : null;
    },
  },
  {
    name: 'and',
    category: 'logic',
    signature: 'and(boolean, boolean, ...) → boolean',
    description: 'True when every argument is true. Same as the `and` / `&&` operator; stops at the first false.',
    example: 'and(prop("Paid"), prop("Shipped"))',
    params: [
      { name: 'a', type: 'boolean' },
      { name: 'more', type: 'boolean', rest: true },
    ],
    returns: T.boolean,
    lazy: (args) => args.every((a) => truthy(a())),
  },
  {
    name: 'or',
    category: 'logic',
    signature: 'or(boolean, boolean, ...) → boolean',
    description: 'True when any argument is true. Same as the `or` / `||` operator; stops at the first true.',
    example: 'or(prop("Urgent"), prop("Overdue"))',
    params: [
      { name: 'a', type: 'boolean' },
      { name: 'more', type: 'boolean', rest: true },
    ],
    returns: T.boolean,
    lazy: (args) => args.some((a) => truthy(a())),
  },
  {
    name: 'not',
    category: 'logic',
    signature: 'not(boolean) → boolean',
    description: 'Flips true and false. Same as the `not` / `!` operator.',
    example: 'not(prop("Done"))',
    params: [{ name: 'value', type: 'boolean' }],
    returns: T.boolean,
    eager: ([v]) => !truthy(v),
  },
  {
    name: 'empty',
    category: 'logic',
    signature: 'empty(value) → boolean   ·   empty() → empty',
    description: 'True when the value is empty: no value, "", [] or 0. With no argument, returns an empty value.',
    example: 'empty(prop("Due"))',
    params: [{ name: 'value', type: 'any', optional: true }],
    returns: (types) => (types.length === 0 ? T.empty : T.boolean),
    eager: (args) => (args.length === 0 ? null : isEmpty(args[0])),
  },
  {
    name: 'equal',
    category: 'logic',
    signature: 'equal(a, b) → boolean',
    description: 'True when both values are equal (deep comparison for lists and dates). Same as `==`.',
    example: 'equal(prop("Status"), "Done")',
    params: [
      { name: 'a', type: 'any' },
      { name: 'b', type: 'any' },
    ],
    returns: T.boolean,
    eager: ([a, b]) => valuesEqual(a, b),
  },
  {
    name: 'unequal',
    category: 'logic',
    signature: 'unequal(a, b) → boolean',
    description: 'True when the values differ. Same as `!=`.',
    example: 'unequal(prop("Owner"), prop("Reviewer"))',
    params: [
      { name: 'a', type: 'any' },
      { name: 'b', type: 'any' },
    ],
    returns: T.boolean,
    eager: ([a, b]) => !valuesEqual(a, b),
  },

  // ---------------------------------------------------------------- Math
  binaryFn('add', '+', 'Adds two numbers, or joins text when either value is text. Same as `+`.', 'add(prop("Price"), prop("Tax"))'),
  binaryFn('subtract', '-', 'Subtracts the second number from the first. Same as `-`.', 'subtract(10, 3) /* 7 */'),
  binaryFn('multiply', '*', 'Multiplies two numbers. Same as `*`.', 'multiply(prop("Qty"), prop("Unit price"))'),
  binaryFn('divide', '/', 'Divides the first number by the second; dividing by 0 is empty. Same as `/`.', 'divide(10, 4) /* 2.5 */'),
  binaryFn('pow', '^', 'Raises the first number to the power of the second. Same as `^`.', 'pow(2, 10) /* 1024 */'),
  binaryFn('mod', '%', 'Remainder of dividing the first number by the second (sign follows the first). Same as `%`.', 'mod(10, 3) /* 1 */'),
  math1('abs', Math.abs, 'Absolute value.', 'abs(-5) /* 5 */'),
  {
    name: 'round',
    category: 'math',
    signature: 'round(number, places?) → number',
    description: 'Rounds to the nearest whole number, or to `places` decimal places (negative places round to tens, hundreds…). Halves round away from zero.',
    example: 'round(3.14159, 2) /* 3.14 */',
    params: [
      { name: 'number', type: 'number' },
      { name: 'places', type: 'number', optional: true },
    ],
    returns: T.number,
    eager: ([v, p]) => {
      const n = numArg(v, 'round');
      if (n === null) return null;
      const places = p === undefined ? 0 : numArg(p, 'round') ?? 0;
      return finite(roundTo(n, places));
    },
  },
  math1('ceil', Math.ceil, 'Rounds up to the next whole number.', 'ceil(4.2) /* 5 */'),
  math1('floor', Math.floor, 'Rounds down to the previous whole number.', 'floor(4.8) /* 4 */'),
  math1('sqrt', Math.sqrt, 'Square root (empty for negative numbers).', 'sqrt(16) /* 4 */'),
  math1('cbrt', Math.cbrt, 'Cube root of a number.', 'cbrt(27) /* 3 */'),
  math1('sign', Math.sign, 'Sign of a number: -1, 0 or 1.', 'sign(-12) /* -1 */'),
  math1('exp', Math.exp, 'e raised to the power of the number.', 'exp(1) /* 2.718… */'),
  math1('ln', Math.log, 'Natural logarithm (empty for 0 and negative numbers).', 'ln(e())'),
  math1('log10', Math.log10, 'Base-10 logarithm.', 'log10(1000) /* 3 */'),
  math1('log2', Math.log2, 'Base-2 logarithm.', 'log2(8) /* 3 */'),
  {
    name: 'pi',
    category: 'math',
    signature: 'pi() → number',
    description: 'The number π.',
    example: 'pi() * 2',
    params: [],
    returns: T.number,
    eager: () => Math.PI,
  },
  {
    name: 'e',
    category: 'math',
    signature: 'e() → number',
    description: "Euler's number e.",
    example: 'e()',
    params: [],
    returns: T.number,
    eager: () => Math.E,
  },
  aggregate('min', (n) => Math.min(...n), 'Smallest of the numbers (lists are expanded, empty values skipped).', 'min(prop("A"), prop("B"), 10)'),
  aggregate('max', (n) => Math.max(...n), 'Largest of the numbers (lists are expanded, empty values skipped).', 'max([3, 9, 4]) /* 9 */'),
  aggregate('sum', (n) => n.reduce((a, b) => a + b, 0), 'Total of the numbers (lists are expanded, empty values skipped).', 'sum(prop("Hours"), 2)', 0),
  aggregate('mean', (n) => n.reduce((a, b) => a + b, 0) / n.length, 'Average of the numbers (lists are expanded, empty values skipped).', 'mean([1, 2, 6]) /* 3 */'),
  aggregate(
    'median',
    (n) => {
      const s = [...n].sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    },
    'Middle value of the numbers (average of the two middle values for an even count).',
    'median([1, 5, 2, 8]) /* 3.5 */',
  ),
  {
    name: 'toNumber',
    category: 'math',
    signature: 'toNumber(value) → number',
    description: 'Converts text ("42", "1.5e3"), booleans (true → 1) and dates (milliseconds since 1970) to a number. Text that is not a number is empty.',
    example: 'toNumber("42") + 1 /* 43 */',
    params: [{ name: 'value', type: 'any' }],
    returns: T.number,
    eager: ([v]) => {
      if (v === null) return null;
      if (typeof v === 'number') return v;
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (typeof v === 'string') {
        const t = v.trim().replace(/,/g, '');
        if (t === '') return null;
        const n = Number(t);
        return Number.isFinite(n) ? n : null;
      }
      if (isDate(v)) return v.start;
      return fail(`toNumber() cannot convert ${Array.isArray(v) ? 'a list' : v.type} to a number`);
    },
  },
  {
    name: 'format',
    category: 'math',
    signature: 'format(value) → text',
    description: 'Converts any value to text, the way it is displayed.',
    example: 'format(42) + " items"',
    params: [{ name: 'value', type: 'any' }],
    returns: T.text,
    eager: ([v], rt) => checkText(rt.text(v)),
  },

  // ---------------------------------------------------------------- Text
  {
    name: 'concat',
    category: 'text',
    signature: 'concat(a, b, ...) → text or list',
    description: 'Joins text values together. When every argument is a list, joins the lists into one list.',
    example: 'concat(prop("First"), " ", prop("Last"))',
    params: [{ name: 'values', type: 'any', rest: true }],
    validate: (ctx) => {
      if (ctx.args.length === 0) ctx.error('concat() needs at least one value', ctx.node);
      const lists = ctx.types.filter((t) => t.kind === 'list').length;
      if (lists > 0 && lists < ctx.types.filter((t) => t.kind !== 'any' && t.kind !== 'empty').length) {
        ctx.error('concat() needs either all lists or no lists', ctx.node);
      }
    },
    returns: (types) => {
      const lists = types.filter((t) => t.kind === 'list');
      if (lists.length > 0 && lists.length === types.filter((t) => t.kind !== 'any' && t.kind !== 'empty').length) {
        return listOf(lists.reduce<FType>((acc, t) => unify(acc, elementType(t) ?? T.any), T.empty));
      }
      if (types.length > 0 && types.every((t) => t.kind === 'any')) return T.any;
      return T.text;
    },
    eager: (args, rt) => {
      const nonEmpty = args.filter((a) => a !== null);
      if (nonEmpty.length > 0 && nonEmpty.every((a) => Array.isArray(a))) {
        const out: FormulaValue[] = [];
        for (const a of nonEmpty as FormulaValue[][]) {
          rt.tick(a.length);
          out.push(...a);
          checkList(out);
        }
        return out;
      }
      let s = '';
      for (const a of args) {
        if (Array.isArray(a)) fail('concat() needs either all lists or no lists');
        s += rt.text(a);
        checkText(s);
      }
      return s;
    },
  },
  {
    name: 'join',
    category: 'text',
    signature: 'join(list, separator?) → text',
    description: 'Joins the items of a list into text, with an optional separator between them.',
    example: 'join(prop("Tags"), ", ")',
    params: [LIST_PARAM, { name: 'separator', type: 'text', optional: true }],
    returns: T.text,
    eager: ([l, sep], rt) => {
      const list = listArg(l, 'join');
      rt.tick(list.length);
      const separator = sep === undefined ? '' : textArg(sep, rt, 'join');
      return checkText(list.map((v) => rt.text(v)).join(separator));
    },
  },
  {
    name: 'length',
    category: 'text',
    signature: 'length(text or list) → number',
    description: 'Number of characters in text, or number of items in a list.',
    example: 'length("Mustard") /* 7 */',
    params: [{ name: 'value', type: ['text', 'list'] }],
    returns: T.number,
    eager: ([v], rt) => (Array.isArray(v) ? v.length : codePoints(textArg(v, rt, 'length')).length),
  },
  {
    name: 'contains',
    category: 'text',
    signature: 'contains(text, search) → boolean',
    description: 'True when the text contains the search text (case-sensitive). On a list, true when the list includes the value.',
    example: 'contains(prop("Email"), "@mustard")',
    params: [
      { name: 'text', type: ['text', 'list'] },
      { name: 'search', type: 'any' },
    ],
    returns: T.boolean,
    eager: ([t, s], rt) => {
      if (Array.isArray(t)) return t.some((v) => valuesEqual(v, s));
      return textArg(t, rt, 'contains').includes(textArg(s, rt, 'contains'));
    },
  },
  {
    name: 'test',
    category: 'text',
    signature: 'test(text, pattern) → boolean',
    description: 'True when the text matches the regular expression. Unsafe patterns (nested repeats like (a+)+) are rejected.',
    example: 'test(prop("Phone"), "^\\\\+234")',
    params: [
      { name: 'text', type: ['text', 'number'] },
      { name: 'pattern', type: 'text' },
    ],
    validate: (ctx) => validatePatternArg(ctx, 1),
    returns: T.boolean,
    eager: ([t, p], rt) => {
      const text = textArg(t, rt, 'test');
      return guardedRegExp(textArg(p, rt, 'test'), false, text).test(text);
    },
  },
  {
    name: 'replace',
    category: 'text',
    signature: 'replace(text, pattern, replacement) → text',
    description: 'Replaces the first match of the regular expression. Use $1, $2… in the replacement for captured groups.',
    example: 'replace("2026-01-31", "(\\\\d+)-(\\\\d+)-(\\\\d+)", "$3/$2/$1")',
    params: [
      { name: 'text', type: ['text', 'number'] },
      { name: 'pattern', type: 'text' },
      { name: 'replacement', type: ['text', 'number'] },
    ],
    validate: (ctx) => validatePatternArg(ctx, 1),
    returns: T.text,
    eager: ([t, p, r], rt) => {
      const text = textArg(t, rt, 'replace');
      return checkText(text.replace(guardedRegExp(textArg(p, rt, 'replace'), false, text), textArg(r, rt, 'replace')));
    },
  },
  {
    name: 'replaceAll',
    category: 'text',
    signature: 'replaceAll(text, pattern, replacement) → text',
    description: 'Replaces every match of the regular expression.',
    example: 'replaceAll("a-b-c", "-", " ") /* "a b c" */',
    params: [
      { name: 'text', type: ['text', 'number'] },
      { name: 'pattern', type: 'text' },
      { name: 'replacement', type: ['text', 'number'] },
    ],
    validate: (ctx) => validatePatternArg(ctx, 1),
    returns: T.text,
    eager: ([t, p, r], rt) => {
      const text = textArg(t, rt, 'replaceAll');
      const replacement = textArg(r, rt, 'replaceAll');
      // Bound the output before building it: each match can add the replacement once.
      const re = guardedRegExp(textArg(p, rt, 'replaceAll'), true, text);
      if (replacement.length > 0 && (text.length + 1) * replacement.length > MAX_TEXT_LENGTH * 4) {
        const matches = text.match(re)?.length ?? 0;
        re.lastIndex = 0;
        if (text.length + matches * replacement.length > MAX_TEXT_LENGTH) fail(`Text is too long (max ${MAX_TEXT_LENGTH} characters)`);
      }
      return checkText(text.replace(re, replacement));
    },
  },
  {
    name: 'lower',
    category: 'text',
    signature: 'lower(text) → text',
    description: 'Converts text to lowercase.',
    example: 'lower("MUSTARD") /* "mustard" */',
    params: [{ name: 'text', type: 'text' }],
    returns: T.text,
    eager: ([t], rt) => textArg(t, rt, 'lower').toLowerCase(),
  },
  {
    name: 'upper',
    category: 'text',
    signature: 'upper(text) → text',
    description: 'Converts text to uppercase.',
    example: 'upper("mustard") /* "MUSTARD" */',
    params: [{ name: 'text', type: 'text' }],
    returns: T.text,
    eager: ([t], rt) => textArg(t, rt, 'upper').toUpperCase(),
  },
  {
    name: 'trim',
    category: 'text',
    signature: 'trim(text) → text',
    description: 'Removes spaces from the start and end of text.',
    example: 'trim("  hi  ") /* "hi" */',
    params: [{ name: 'text', type: 'text' }],
    returns: T.text,
    eager: ([t], rt) => textArg(t, rt, 'trim').trim(),
  },
  {
    name: 'split',
    category: 'text',
    signature: 'split(text, separator) → list of text',
    description: 'Splits text into a list at each separator. An empty separator splits into characters.',
    example: 'split("a,b,c", ",") /* ["a", "b", "c"] */',
    params: [
      { name: 'text', type: 'text' },
      { name: 'separator', type: 'text', optional: true },
    ],
    returns: listOf(T.text),
    eager: ([t, s], rt) => {
      const text = textArg(t, rt, 'split');
      const sep = s === undefined ? ' ' : textArg(s, rt, 'split');
      const parts = sep === '' ? codePoints(text) : text.split(sep, MAX_LIST_SIZE + 1);
      rt.tick(parts.length);
      return checkList(parts);
    },
  },
  {
    name: 'slice',
    category: 'text',
    signature: 'slice(text or list, start, end?) → text or list',
    description: 'Part of text or a list from `start` up to (not including) `end`. Negative positions count from the end.',
    example: 'slice("Mustard", 0, 4) /* "Must" */',
    params: [
      { name: 'value', type: ['text', 'list'] },
      { name: 'start', type: 'number' },
      { name: 'end', type: 'number', optional: true },
    ],
    returns: (types) => (first(types).kind === 'list' ? first(types) : T.text),
    eager: ([v, s, e], rt) => {
      const startN = numArg(s, 'slice');
      const endN = e === undefined ? null : numArg(e, 'slice');
      if (Array.isArray(v)) return v.slice(sliceIndex(startN, v.length, 0), sliceIndex(endN, v.length, v.length));
      const chars = codePoints(textArg(v, rt, 'slice'));
      return chars.slice(sliceIndex(startN, chars.length, 0), sliceIndex(endN, chars.length, chars.length)).join('');
    },
  },
  {
    name: 'repeat',
    category: 'text',
    signature: 'repeat(text, times) → text',
    description: 'Repeats text a number of times.',
    example: 'repeat("★", prop("Rating"))',
    params: [
      { name: 'text', type: 'text' },
      { name: 'times', type: 'number' },
    ],
    returns: T.text,
    eager: ([t, n], rt) => {
      const text = textArg(t, rt, 'repeat');
      const times = numArg(n, 'repeat');
      if (times === null) return '';
      const count = Math.max(0, Math.trunc(times));
      if (text.length * count > MAX_TEXT_LENGTH) fail(`Text is too long (max ${MAX_TEXT_LENGTH} characters)`);
      return text.repeat(count);
    },
  },
  ...(['padStart', 'padEnd'] as const).map(
    (name): FunctionDef => ({
      name,
      category: 'text',
      signature: `${name}(text, length, pad?) → text`,
      description: `Pads text at the ${name === 'padStart' ? 'start' : 'end'} with \`pad\` (default a space) until it is \`length\` characters long.`,
      example: name === 'padStart' ? 'padStart(format(7), 3, "0") /* "007" */' : 'padEnd("ab", 4, ".") /* "ab.." */',
      params: [
        { name: 'text', type: ['text', 'number'] },
        { name: 'length', type: 'number' },
        { name: 'pad', type: 'text', optional: true },
      ],
      returns: T.text,
      eager: ([t, l, p], rt) => {
        const text = textArg(t, rt, name);
        const len = numArg(l, name);
        if (len === null) return text;
        const target = Math.trunc(len);
        if (target > MAX_TEXT_LENGTH) fail(`Text is too long (max ${MAX_TEXT_LENGTH} characters)`);
        const pad = p === undefined ? ' ' : textArg(p, rt, name);
        return name === 'padStart' ? text.padStart(target, pad) : text.padEnd(target, pad);
      },
    }),
  ),
  {
    name: 'link',
    category: 'text',
    signature: 'link(label, url) → text',
    description: 'A link with a label. Results are plain text (the label; the URL when the label is empty).',
    example: 'link("Website", prop("URL"))',
    params: [
      { name: 'label', type: 'text' },
      { name: 'url', type: 'text' },
    ],
    returns: T.text,
    eager: ([l, u], rt) => textArg(l, rt, 'link') || textArg(u, rt, 'link'),
  },
  {
    name: 'style',
    category: 'text',
    signature: 'style(text, styles...) → text',
    description: 'Styles text ("b", "i", "u", "s", "c", colours like "red" or "red_background"). Styles are not kept: the result is the plain text.',
    example: 'style("Overdue", "b", "red")',
    params: [
      { name: 'text', type: ['text', 'number'] },
      { name: 'styles', type: 'text', rest: true },
    ],
    returns: T.text,
    eager: ([t], rt) => textArg(t, rt, 'style'),
  },
  {
    name: 'unstyle',
    category: 'text',
    signature: 'unstyle(text, styles...?) → text',
    description: 'Removes styles from text. Returns the plain text.',
    example: 'unstyle(prop("Label"))',
    params: [
      { name: 'text', type: ['text', 'number'] },
      { name: 'styles', type: 'text', rest: true },
    ],
    returns: T.text,
    eager: ([t], rt) => textArg(t, rt, 'unstyle'),
  },

  // ---------------------------------------------------------------- Date
  {
    name: 'now',
    category: 'date',
    signature: 'now() → date',
    description: 'The current date and time. Formulas using now() are re-evaluated nightly.',
    example: 'dateBetween(prop("Due"), now(), "hours")',
    params: [],
    returns: T.date,
    timeDependent: true,
    eager: (_args, rt) => makeDate(rt.env.now.getTime(), true),
  },
  {
    name: 'today',
    category: 'date',
    signature: 'today() → date',
    description: "Today's date (no time) in the workspace time zone. Formulas using today() are re-evaluated nightly.",
    example: 'prop("Due") < today()',
    params: [],
    returns: T.date,
    timeDependent: true,
    eager: (_args, rt) => makeDate(startOfDay(rt.env.now.getTime(), rt.tz), false),
  },
  {
    name: 'dateAdd',
    category: 'date',
    signature: 'dateAdd(date, amount, unit) → date',
    description: 'Adds an amount of time. Units: years, quarters, months, weeks, days, hours, minutes (also seconds, milliseconds). Days and larger keep the time of day across daylight-saving changes; months clamp to the month end.',
    example: 'prop("Start").dateAdd(2, "weeks")',
    params: [
      { name: 'date', type: 'date' },
      { name: 'amount', type: 'number' },
      { name: 'unit', type: 'text' },
    ],
    validate: (ctx) => validateUnit(ctx, 2),
    returns: T.date,
    eager: ([d, n, u], rt) => {
      const date = dateArg(d, 'dateAdd');
      const amount = numArg(n, 'dateAdd');
      const unit = unitArg(u, 'dateAdd', rt);
      if (date === null || amount === null) return null;
      return shiftDate(date, amount, unit, rt, 'dateAdd');
    },
  },
  {
    name: 'dateSubtract',
    category: 'date',
    signature: 'dateSubtract(date, amount, unit) → date',
    description: 'Subtracts an amount of time (same units as dateAdd).',
    example: 'dateSubtract(prop("Due"), 3, "days")',
    params: [
      { name: 'date', type: 'date' },
      { name: 'amount', type: 'number' },
      { name: 'unit', type: 'text' },
    ],
    validate: (ctx) => validateUnit(ctx, 2),
    returns: T.date,
    eager: ([d, n, u], rt) => {
      const date = dateArg(d, 'dateSubtract');
      const amount = numArg(n, 'dateSubtract');
      const unit = unitArg(u, 'dateSubtract', rt);
      if (date === null || amount === null) return null;
      return shiftDate(date, -amount, unit, rt, 'dateSubtract');
    },
  },
  {
    name: 'dateBetween',
    category: 'date',
    signature: 'dateBetween(date1, date2, unit) → number',
    description: 'Whole units from date2 to date1 (positive when date1 is later), truncated toward zero. Days count calendar days in the workspace time zone.',
    example: 'dateBetween(prop("Due"), today(), "days")',
    params: [
      { name: 'date1', type: 'date' },
      { name: 'date2', type: 'date' },
      { name: 'unit', type: 'text' },
    ],
    validate: (ctx) => validateUnit(ctx, 2),
    returns: T.number,
    eager: ([a, b, u], rt) => {
      const d1 = dateArg(a, 'dateBetween');
      const d2 = dateArg(b, 'dateBetween');
      const unit = unitArg(u, 'dateBetween', rt);
      if (d1 === null || d2 === null) return null;
      return finite(diffUnits(d1.start, d2.start, unit, rt.tz));
    },
  },
  {
    name: 'dateRange',
    category: 'date',
    signature: 'dateRange(start, end) → date',
    description: 'A date range from the start of the first date to the end of the second (swapped if reversed).',
    example: 'dateRange(prop("Start"), prop("End"))',
    params: [
      { name: 'start', type: 'date' },
      { name: 'end', type: 'date' },
    ],
    returns: T.date,
    eager: ([a, b]) => {
      const s = dateArg(a, 'dateRange');
      const e = dateArg(b, 'dateRange');
      if (s === null) return e;
      if (e === null) return s;
      const from = s.start;
      const to = e.end ?? e.start;
      return makeDate(Math.min(from, to), s.time || e.time, Math.max(from, to));
    },
  },
  {
    name: 'dateStart',
    category: 'date',
    signature: 'dateStart(date) → date',
    description: 'The start of a date range (the date itself when it is not a range).',
    example: 'dateStart(prop("Sprint"))',
    params: [{ name: 'date', type: 'date' }],
    returns: T.date,
    eager: ([v]) => {
      const d = dateArg(v, 'dateStart');
      return d === null ? null : makeDate(d.start, d.time);
    },
  },
  {
    name: 'dateEnd',
    category: 'date',
    signature: 'dateEnd(date) → date',
    description: 'The end of a date range (the date itself when it is not a range).',
    example: 'dateEnd(prop("Sprint"))',
    params: [{ name: 'date', type: 'date' }],
    returns: T.date,
    eager: ([v]) => {
      const d = dateArg(v, 'dateEnd');
      return d === null ? null : makeDate(d.end ?? d.start, d.time);
    },
  },
  {
    name: 'formatDate',
    category: 'date',
    signature: 'formatDate(date, format?) → text',
    description:
      'Formats a date in the workspace time zone. Tokens: YYYY YY Q MMMM MMM MM M DDDD DDD DD Do D dddd ddd dd d E WW W GGGG HH H hh h mm m ss s SSS A a ZZ Z X x; wrap literal text in [brackets]. Without a format, uses the standard display.',
    example: 'formatDate(prop("Due"), "dddd, MMMM Do YYYY")',
    params: [
      { name: 'date', type: 'date' },
      { name: 'format', type: 'text', optional: true },
    ],
    returns: T.text,
    eager: ([v, f], rt) => {
      const d = dateArg(v, 'formatDate');
      if (d === null) return '';
      if (f === undefined || f === null) return rt.text(d);
      const fmt = textArg(f, rt, 'formatDate');
      const one = (ms: number) => formatWithTokens(ms, fmt, rt.tz);
      return checkText(d.end !== null && d.end !== undefined ? `${one(d.start)} → ${one(d.end)}` : one(d.start));
    },
  },
  {
    name: 'parseDate',
    category: 'date',
    signature: 'parseDate(text) → date',
    description: 'Parses an ISO-8601 date ("2026-01-31", "2026-01-31T14:30", "2026-01-31T14:30:00Z"). Times without an offset are in the workspace time zone. Invalid text is empty.',
    example: 'parseDate("2026-12-25")',
    params: [{ name: 'text', type: 'text' }],
    returns: T.date,
    eager: ([t], rt) => {
      const parsed = parseIsoDate(textArg(t, rt, 'parseDate'), rt.tz);
      return parsed ? makeDate(parsed.ms, parsed.time) : null;
    },
  },
  datePart('year', 'Year of the date in the workspace time zone.', 'year(prop("Due"))', (d, rt) => zonedParts(d.start, rt.tz).year),
  datePart('month', 'Month of the date, 1 (January) to 12 (December).', 'month(prop("Due"))', (d, rt) => zonedParts(d.start, rt.tz).month),
  datePart('week', 'ISO-8601 week number (1–53); weeks start on Monday.', 'week(prop("Due"))', (d, rt) => {
    const p = zonedParts(d.start, rt.tz);
    return isoWeek(p.year, p.month, p.day);
  }),
  datePart('day', 'Day of the week, 1 (Monday) to 7 (Sunday), as in Notion. Use date() for the day of the month.', 'day(today()) >= 6 /* weekend */', (d, rt) => zonedParts(d.start, rt.tz).weekday),
  datePart('date', 'Day of the month, 1 to 31.', 'date(prop("Due"))', (d, rt) => zonedParts(d.start, rt.tz).day),
  datePart('hour', 'Hour of the day, 0 to 23.', 'hour(now())', (d, rt) => zonedParts(d.start, rt.tz).hour),
  datePart('minute', 'Minute of the hour, 0 to 59.', 'minute(now())', (d, rt) => zonedParts(d.start, rt.tz).minute),
  datePart('second', 'Second of the minute, 0 to 59.', 'second(now())', (d, rt) => zonedParts(d.start, rt.tz).second),
  datePart('timestamp', 'Milliseconds since 1970-01-01T00:00:00Z.', 'timestamp(now())', (d) => d.start),
  {
    name: 'fromTimestamp',
    category: 'date',
    signature: 'fromTimestamp(milliseconds) → date',
    description: 'The date and time for a number of milliseconds since 1970-01-01T00:00:00Z.',
    example: 'fromTimestamp(1767225600000)',
    params: [{ name: 'milliseconds', type: 'number' }],
    returns: T.date,
    eager: ([v]) => {
      const n = numArg(v, 'fromTimestamp');
      if (n === null) return null;
      if (Math.abs(n) > 8.64e15) return null;
      return makeDate(Math.trunc(n), true);
    },
  },

  // ---------------------------------------------------------------- List
  {
    name: 'at',
    category: 'list',
    signature: 'at(list, index) → value',
    description: 'The item at a position (0 is the first; negative positions count from the end). Empty when out of range.',
    example: 'at(prop("Tags"), 0)',
    params: [LIST_PARAM, { name: 'index', type: 'number' }],
    returns: elementOfFirst,
    eager: ([l, i]) => {
      const list = listArg(l, 'at');
      const n = numArg(i, 'at');
      if (n === null) return null;
      const idx = Math.trunc(n) < 0 ? list.length + Math.trunc(n) : Math.trunc(n);
      return idx >= 0 && idx < list.length ? list[idx] : null;
    },
  },
  {
    name: 'first',
    category: 'list',
    signature: 'first(list) → value',
    description: 'The first item of a list (empty for an empty list).',
    example: 'first(prop("Assignees"))',
    params: [LIST_PARAM],
    returns: elementOfFirst,
    eager: ([l]) => listArg(l, 'first')[0] ?? null,
  },
  {
    name: 'last',
    category: 'list',
    signature: 'last(list) → value',
    description: 'The last item of a list (empty for an empty list).',
    example: 'last(split("a/b/c", "/")) /* "c" */',
    params: [LIST_PARAM],
    returns: elementOfFirst,
    eager: ([l]) => {
      const list = listArg(l, 'last');
      return list.length ? list[list.length - 1] : null;
    },
  },
  {
    name: 'sort',
    category: 'list',
    signature: 'sort(list, key?) → list',
    description: 'Sorts a list ascending (numbers, text, dates; empty items last). An optional key expression using `current` sorts by that value.',
    example: 'sort([3, 1, 2]) /* [1, 2, 3] */',
    params: [LIST_PARAM, { name: 'key', type: 'any', optional: true, lambda: true }],
    returns: first,
    lambda: (list, fn, _rest, rt) => {
      const keys = fn ? list.map((v, i) => fn(v, i)) : list;
      return stableSort(list, keys, rt);
    },
  },
  {
    name: 'reverse',
    category: 'list',
    signature: 'reverse(list) → list',
    description: 'The list in reverse order.',
    example: 'reverse([1, 2, 3]) /* [3, 2, 1] */',
    params: [LIST_PARAM],
    returns: first,
    eager: ([l], rt) => {
      const list = listArg(l, 'reverse');
      rt.tick(list.length);
      return [...list].reverse();
    },
  },
  {
    name: 'unique',
    category: 'list',
    signature: 'unique(list) → list',
    description: 'The list without duplicate items (first occurrences kept).',
    example: 'unique([1, 2, 1]) /* [1, 2] */',
    params: [LIST_PARAM],
    returns: first,
    eager: ([l], rt) => {
      const list = listArg(l, 'unique');
      rt.tick(list.length);
      const seen = new Set<string>();
      return list.filter((v) => {
        const k = valueKey(v);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    },
  },
  {
    name: 'includes',
    category: 'list',
    signature: 'includes(list, value) → boolean',
    description: 'True when the list contains the value. On text, true when the text contains it.',
    example: 'includes(prop("Tags"), "Urgent")',
    params: [
      { name: 'list', type: ['list', 'text'] },
      { name: 'value', type: 'any' },
    ],
    returns: T.boolean,
    eager: ([l, v], rt) => {
      if (typeof l === 'string') return l.includes(textArg(v, rt, 'includes'));
      const list = listArg(l, 'includes');
      rt.tick(list.length);
      return list.some((x) => valuesEqual(x, v));
    },
  },
  {
    name: 'flat',
    category: 'list',
    signature: 'flat(list) → list',
    description: 'Flattens a list of lists by one level.',
    example: 'flat([[1, 2], [3]]) /* [1, 2, 3] */',
    params: [LIST_PARAM],
    returns: (types) => {
      const el = elementOfFirst(types);
      return el.kind === 'list' ? el : el.kind === 'any' ? listOf(T.any) : first(types);
    },
    eager: ([l], rt) => {
      const out: FormulaValue[] = [];
      for (const item of listArg(l, 'flat')) {
        if (Array.isArray(item)) {
          rt.tick(item.length);
          out.push(...item);
        } else out.push(item);
        checkList(out);
      }
      return out;
    },
  },
  {
    name: 'map',
    category: 'list',
    signature: 'map(list, expression) → list',
    description: 'A new list with the expression applied to each item. Use `current` for the item and `index` for its position.',
    example: 'map([1, 2, 3], current * 10) /* [10, 20, 30] */',
    params: [LIST_PARAM, { name: 'expression', type: 'any', lambda: true }],
    returns: (types) => listOf(types[1] ?? T.any),
    lambda: (list, fn) => (fn ? list.map((v, i) => fn(v, i)) : list),
  },
  {
    name: 'filter',
    category: 'list',
    signature: 'filter(list, condition) → list',
    description: 'The items for which the condition is true (`current` is the item, `index` its position).',
    example: 'filter([1, 5, 10], current > 3) /* [5, 10] */',
    params: [LIST_PARAM, { name: 'condition', type: 'boolean', lambda: true }],
    validate: lambdaReturnsBoolean,
    returns: first,
    lambda: (list, fn) => (fn ? list.filter((v, i) => truthy(fn(v, i))) : list),
  },
  {
    name: 'find',
    category: 'list',
    signature: 'find(list, condition) → value',
    description: 'The first item for which the condition is true, or empty.',
    example: 'find(prop("Scores"), current > 90)',
    params: [LIST_PARAM, { name: 'condition', type: 'boolean', lambda: true }],
    validate: lambdaReturnsBoolean,
    returns: elementOfFirst,
    lambda: (list, fn) => {
      for (let i = 0; i < list.length; i++) if (fn && truthy(fn(list[i], i))) return list[i];
      return null;
    },
  },
  {
    name: 'findIndex',
    category: 'list',
    signature: 'findIndex(list, condition) → number',
    description: 'Position of the first item for which the condition is true, or -1.',
    example: 'findIndex(["a", "b"], current == "b") /* 1 */',
    params: [LIST_PARAM, { name: 'condition', type: 'boolean', lambda: true }],
    validate: lambdaReturnsBoolean,
    returns: T.number,
    lambda: (list, fn) => {
      for (let i = 0; i < list.length; i++) if (fn && truthy(fn(list[i], i))) return i;
      return -1;
    },
  },
  {
    name: 'some',
    category: 'list',
    signature: 'some(list, condition) → boolean',
    description: 'True when the condition is true for at least one item.',
    example: 'some(prop("Tasks done"), current == false)',
    params: [LIST_PARAM, { name: 'condition', type: 'boolean', lambda: true }],
    validate: lambdaReturnsBoolean,
    returns: T.boolean,
    lambda: (list, fn) => list.some((v, i) => !!fn && truthy(fn(v, i))),
  },
  {
    name: 'every',
    category: 'list',
    signature: 'every(list, condition) → boolean',
    description: 'True when the condition is true for every item (true for an empty list).',
    example: 'every([2, 4], current % 2 == 0) /* true */',
    params: [LIST_PARAM, { name: 'condition', type: 'boolean', lambda: true }],
    validate: lambdaReturnsBoolean,
    returns: T.boolean,
    lambda: (list, fn) => list.every((v, i) => !fn || truthy(fn(v, i))),
  },
  {
    name: 'count',
    category: 'list',
    signature: 'count(list, condition?) → number',
    description: 'Number of items, or number of items for which the condition is true.',
    example: 'count(prop("Scores"), current >= 50)',
    params: [LIST_PARAM, { name: 'condition', type: 'boolean', optional: true, lambda: true }],
    validate: lambdaReturnsBoolean,
    returns: T.number,
    lambda: (list, fn) => {
      if (!fn) return list.length;
      let n = 0;
      for (let i = 0; i < list.length; i++) if (truthy(fn(list[i], i))) n++;
      return n;
    },
  },

  // ---------------------------------------------------------------- People & pages
  {
    name: 'name',
    category: 'people',
    signature: 'name(person or page) → text',
    description: "A person's display name or a page's title. On a list, returns a list of names.",
    example: 'name(prop("Created by"))',
    params: [{ name: 'value', type: ['person', 'page', 'list'] }],
    returns: textOrList,
    eager: ([v], rt) => mapPeople(v, rt, (x) => personName(x, rt, 'name')),
  },
  {
    name: 'email',
    category: 'people',
    signature: 'email(person) → text',
    description: "A person's email address. On a list, returns a list of emails.",
    example: 'email(first(prop("Owner")))',
    params: [{ name: 'person', type: ['person', 'list'] }],
    returns: textOrList,
    eager: ([v], rt) =>
      mapPeople(v, rt, (x) => {
        if (x === null) return '';
        if (!isPerson(x)) return fail(`email() expects a person`);
        return rt.env.userEmail?.(x.id) ?? '';
      }),
  },
  {
    name: 'id',
    category: 'people',
    signature: 'id(person or page?) → text',
    description: 'The id of a person or page. With no argument, the id of this row.',
    example: 'id()',
    params: [{ name: 'value', type: ['person', 'page', 'list'], optional: true }],
    returns: (types) => (types.length === 0 ? T.text : textOrList(types)),
    eager: (args, rt) => {
      if (args.length === 0) return rt.env.row.id;
      return mapPeople(args[0], rt, (x) => {
        if (x === null) return '';
        if (isPerson(x) || isPage(x)) return x.id;
        return fail('id() expects a person or page');
      });
    },
  },
];

/** Function definitions by exact name. */
export const FUNCTIONS: ReadonlyMap<string, FunctionDef> = new Map(DEFS.map((d) => [d.name, d]));

const BY_LOWER = new Map(DEFS.map((d) => [d.name.toLowerCase(), d]));

/** Looks a function up by name (case-insensitive: `dateadd` finds `dateAdd`). */
export function lookupFunction(name: string): FunctionDef | undefined {
  return FUNCTIONS.get(name) ?? BY_LOWER.get(name.toLowerCase());
}

/** Metadata for the formula editor's autocomplete and inline docs, sorted by category then name. */
export const FORMULA_FUNCTIONS: readonly FormulaFunctionInfo[] = DEFS.map((d) => ({
  name: d.name,
  category: d.category,
  signature: d.signature,
  description: d.description,
  example: d.example,
  minArgs: minArgs(d),
  maxArgs: maxArgs(d),
}));
