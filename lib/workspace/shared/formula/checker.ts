/**
 * Static type checker. Walks the AST once, computing a type per node and collecting
 * errors with source ranges. Checking never stops at the first type error, so the editor
 * can underline every problem.
 */
import type { PropertyDef } from '../types';
import type { CallNode, FormulaError, FormulaNode, SourceRange } from './ast';
import { T, elementType, fits, listOf, propertyType, toFormulaType, typeToString, unify, type FType } from './ftypes';
import { acceptsType, kindToString, lookupFunction, maxArgs, minArgs, type CheckContext } from './functions';
import { parseFormula } from './parser';
import { checkBinary } from './runtime';
import type { FormulaType } from '../types';

export type Schema = Record<string, PropertyDef>;

export interface CheckResult {
  ast: FormulaNode | null;
  /** Static type of the whole formula (`any` when unknown or when there are errors). */
  type: FType;
  /** The type to store as the formula property's `resultType`; null when not determinable. */
  resultType: FormulaType | null;
  errors: FormulaError[];
}

/** Variables in scope: `let` names, and `current` / `index` inside list functions. */
type Scope = ReadonlyMap<string, FType>;

const EMPTY_SCOPE: Scope = new Map();

/**
 * Resolves a property reference by name. Exact name first, then property id, then a
 * case-insensitive, trimmed name match.
 */
export function findProperty(schema: Schema, name: string): PropertyDef | undefined {
  const props = Object.values(schema);
  return (
    props.find((p) => p.name === name) ??
    schema[name] ??
    props.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase())
  );
}

/**
 * Bare identifiers: a name bound by `let`/`lets` (or `current`/`index` inside a list
 * function) wins; otherwise a property whose name is exactly the identifier (case-
 * sensitive). Names with spaces or punctuation need `prop("Name")`.
 */
export function findBareProperty(schema: Schema, name: string): PropertyDef | undefined {
  return Object.values(schema).find((p) => p.name === name);
}

/** Caches formula property types (and cycle state) across nested checks of one schema. */
export class SchemaTypes {
  private readonly cache = new Map<string, { type: FType; error?: string }>();
  private readonly stack: string[] = [];

  constructor(readonly schema: Schema) {}

  /** Type of a property; for formulas, the checked type of its expression. */
  typeOf(prop: PropertyDef): { type: FType; error?: string } {
    if (prop.type !== 'formula') return { type: propertyType(prop) };
    const cached = this.cache.get(prop.id);
    if (cached) return cached;
    const at = this.stack.indexOf(prop.id);
    if (at !== -1) {
      const names = [...this.stack.slice(at), prop.id].map((id) => this.schema[id]?.name ?? id);
      return { type: T.any, error: `Circular reference: ${names.join(' → ')}` };
    }
    const result = this.within(prop.id, () => checkWith(prop.expression ?? '', this, prop.id));
    const circular = result.errors.find((e) => e.message.startsWith('Circular reference'));
    const entry = result.errors.length
      ? { type: result.type, error: circular?.message ?? `Formula "${prop.name}" has an error: ${result.errors[0].message}` }
      : { type: result.type };
    this.cache.set(prop.id, entry);
    return entry;
  }

  /** Runs `fn` with `propertyId` marked as being checked (references back to it are cycles). */
  within<R>(propertyId: string, fn: () => R): R {
    this.stack.push(propertyId);
    try {
      return fn();
    } finally {
      this.stack.pop();
    }
  }
}

class Checker {
  readonly errors: FormulaError[] = [];

  constructor(
    private readonly types: SchemaTypes,
    private readonly selfId: string | undefined,
  ) {}

  private error(message: string, range: SourceRange): void {
    // Report each location once (outer nodes often repeat inner problems).
    if (this.errors.some((e) => e.start === range.start && e.end === range.end && e.message === message)) return;
    this.errors.push({ message, start: range.start, end: range.end });
  }

  private propRef(prop: PropertyDef, range: SourceRange): FType {
    if (this.selfId && prop.id === this.selfId) {
      this.error('A formula cannot refer to itself', range);
      return T.any;
    }
    const { type, error } = this.types.typeOf(prop);
    if (error) this.error(error, range);
    return type;
  }

  check(node: FormulaNode, scope: Scope): FType {
    switch (node.kind) {
      case 'number':
        return T.number;
      case 'string':
        return T.text;
      case 'boolean':
        return T.boolean;
      case 'list': {
        let el: FType = T.empty;
        for (const item of node.items) el = unify(el, this.check(item, scope));
        return listOf(node.items.length === 0 ? T.any : el.kind === 'empty' ? T.any : el);
      }
      case 'ident': {
        const bound = scope.get(node.name);
        if (bound) return bound;
        const prop = findBareProperty(this.types.schema, node.name);
        if (prop) return this.propRef(prop, node);
        if (node.name === 'current' || node.name === 'index') {
          this.error(`"${node.name}" can only be used inside map, filter, find, findIndex, some, every, count or sort`, node);
          return T.any;
        }
        const fn = lookupFunction(node.name);
        const loose = findProperty(this.types.schema, node.name);
        this.error(
          fn
            ? `${fn.name} is a function; call it with parentheses: ${fn.name}(…)`
            : loose
              ? `Unknown name "${node.name}". Did you mean prop("${loose.name}")?`
              : `Unknown name "${node.name}". Use prop("Name") to refer to a property`,
          node,
        );
        return T.any;
      }
      case 'prop': {
        const prop = findProperty(this.types.schema, node.name);
        if (!prop) {
          this.error(`Unknown property "${node.name}"`, { start: node.nameStart, end: node.nameEnd });
          return T.any;
        }
        return this.propRef(prop, node);
      }
      case 'unary': {
        const t = this.check(node.operand, scope);
        if (node.op === 'not') {
          if (!fits(t, 'boolean')) this.error(`"not" needs a true/false value but got ${typeToString(t)}`, node.operand);
          return T.boolean;
        }
        if (!fits(t, 'number')) this.error(`"${node.op}" needs a number but got ${typeToString(t)}`, node.operand);
        return T.number;
      }
      case 'binary': {
        const l = this.check(node.left, scope);
        const r = this.check(node.right, scope);
        const result = checkBinary(node.op, l, r);
        if (result.error) {
          const range = result.error.side === 'left' ? node.left : result.error.side === 'right' ? node.right : node;
          this.error(result.error.message, range);
        }
        return result.type;
      }
      case 'conditional': {
        const t = this.check(node.test, scope);
        if (!fits(t, 'boolean')) this.error(`Condition must be true or false, but it is ${typeToString(t)}`, node.test);
        return unify(this.check(node.consequent, scope), this.check(node.alternate, scope));
      }
      case 'let': {
        let inner = scope;
        for (const b of node.bindings) {
          const t = this.check(b.value, inner);
          inner = new Map(inner).set(b.name, t);
        }
        return this.check(node.body, inner);
      }
      case 'call':
        return this.checkCall(node, scope);
      default:
        return T.any;
    }
  }

  private checkCall(node: CallNode, scope: Scope): FType {
    const def = lookupFunction(node.name);
    const nameRange = { start: node.nameStart, end: node.nameEnd };
    if (!def) {
      for (const a of node.args) this.check(a, scope);
      this.error(`Unknown function "${node.name}"`, nameRange);
      return T.any;
    }
    const min = minArgs(def);
    const max = maxArgs(def);
    const n = node.args.length;
    if (n < min || n > max) {
      const expected = max === Infinity ? `at least ${min}` : min === max ? `${min}` : `${min} to ${max}`;
      // Method calls count the receiver; say so in the message.
      this.error(`${def.name}() takes ${expected} argument${max === 1 && min === 1 ? '' : 's'} but got ${n}${node.method ? ' (including the value before the dot)' : ''}`, node);
    }
    const types: FType[] = [];
    for (let i = 0; i < n; i++) {
      const arg = node.args[i];
      const param = def.params[Math.min(i, def.params.length - 1)];
      if (!param) {
        types.push(this.check(arg, scope));
        continue;
      }
      let t: FType;
      if (param.lambda && i > 0) {
        const el = elementType(types[0] ?? T.any) ?? T.any;
        const inner = new Map(scope).set('current', el).set('index', T.number);
        t = this.check(arg, inner);
      } else {
        t = this.check(arg, scope);
      }
      types.push(t);
      if (!param.lambda && !acceptsType(t, param.type)) {
        this.error(`${def.name}() expects ${kindToString(param.type)} for "${param.name}" but got ${typeToString(t)}`, arg);
      }
    }
    const ctx: CheckContext = {
      node,
      args: node.args,
      types,
      error: (message, range) => this.error(message, range ?? node),
    };
    def.validate?.(ctx);
    return typeof def.returns === 'function' ? def.returns(types, ctx) : def.returns;
  }
}

/** Checks `expression` against a shared SchemaTypes cache. */
export function checkWith(expression: string, types: SchemaTypes, selfId?: string): CheckResult {
  const { ast, errors } = parseFormula(expression);
  if (!ast) return { ast: null, type: T.any, resultType: null, errors };
  const checker = new Checker(types, selfId);
  let type: FType;
  try {
    type = checker.check(ast, EMPTY_SCOPE);
  } catch (e) {
    // Only a pathological AST (deeper than the parser allows) could get here.
    checker.errors.push({ message: e instanceof Error ? e.message : 'Could not check formula', start: 0, end: expression.length });
    type = T.any;
  }
  const errs = checker.errors.sort((a, b) => a.start - b.start || a.end - b.end);
  return { ast, type, resultType: errs.length ? null : toFormulaType(type), errors: errs };
}

/**
 * Parses and type-checks a formula. `propertyId` is the formula's own property (so
 * self-references and cycles through other formulas are reported); the expression may
 * differ from the one stored in the schema (the editor checks drafts).
 */
export function checkFormula(expression: string, schema: Schema, propertyId?: string): CheckResult {
  const types = new SchemaTypes(schema);
  if (!propertyId) return checkWith(expression, types);
  return types.within(propertyId, () => checkWith(expression, types, propertyId));
}
