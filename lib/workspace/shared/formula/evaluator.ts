/**
 * Compiles a checked AST into a tree of closures (no `eval`, no `new Function`) and runs
 * it against a FormulaEnv.
 */
import type { FormulaType, PropertyDef } from '../types';
import { safeTimeZone } from '../query/dates';
import type { CallNode, FormulaError, FormulaNode } from './ast';
import { SchemaTypes, checkWith, findBareProperty, findProperty, type Schema } from './checker';
import { callsTimeFunction, evaluationOrder, isTimeDependent, referencedProperties } from './deps';
import { rollupType, type FType } from './ftypes';
import { lookupFunction, type FunctionDef, type Thunk } from './functions';
import { FormulaRuntimeError, MAX_FORMULA_DEPTH } from './limits';
import { readStoredProperty } from './properties';
import { checkList, createRuntime, evalBinary, fail, listArg, truthy, type FormulaEnv, type Runtime } from './runtime';
import { coerceExternal, runtimeType, type FormulaValue } from './values';

interface Frame {
  values: FormulaValue[];
  parent: Frame | null;
}

type Ev = (rt: Runtime, frame: Frame | null) => FormulaValue;

/** Compile-time scope: one entry per runtime frame, innermost last. */
type CScope = readonly (readonly string[])[];

export interface CompiledFormula {
  expression: string;
  ast: FormulaNode | null;
  /** Static result type (`any` when unknown). */
  type: FType;
  /** Value for the property's `resultType`; null when unknown or the formula has errors. */
  resultType: FormulaType | null;
  /** Parse and type errors. A formula with errors cannot be evaluated. */
  errors: FormulaError[];
  /** Calls now()/today(), directly or through referenced formulas. */
  timeDependent: boolean;
  /** Property ids this formula reads directly. */
  dependencies: string[];
  /** Property this formula belongs to, when compiled for one. */
  propertyId?: string;
  /** @internal closure tree; null when there are errors. */
  readonly run: Ev | null;
  /** @internal schema the formula was compiled against. */
  readonly schema: Schema;
}

export type FormulaResult =
  | { ok: true; value: FormulaValue; type: FormulaType }
  | { ok: false; error: string; start?: number; end?: number };

// --- Compilation -------------------------------------------------------------------------

function tag<T extends Ev>(node: { start: number; end: number }, ev: T): Ev {
  return (rt, frame) => {
    try {
      return ev(rt, frame);
    } catch (e) {
      if (e instanceof FormulaRuntimeError && e.start === undefined) {
        e.start = node.start;
        e.end = node.end;
      }
      throw e;
    }
  };
}

class Compiler {
  constructor(
    private readonly schema: Schema,
    private readonly types: SchemaTypes,
  ) {}

  compile(node: FormulaNode, scope: CScope): Ev {
    const inner = this.compileNode(node, scope);
    return (rt, frame) => {
      rt.tick();
      return inner(rt, frame);
    };
  }

  private lookup(name: string, scope: CScope): Ev | null {
    for (let depth = 0; depth < scope.length; depth++) {
      const names = scope[scope.length - 1 - depth];
      const slot = names.lastIndexOf(name);
      if (slot === -1) continue;
      return (_rt, frame) => {
        let f = frame;
        for (let d = 0; d < depth && f; d++) f = f.parent;
        return f ? f.values[slot] ?? null : null;
      };
    }
    return null;
  }

  private compileNode(node: FormulaNode, scope: CScope): Ev {
    switch (node.kind) {
      case 'number':
      case 'string':
      case 'boolean': {
        const value = node.value;
        return () => value;
      }
      case 'list': {
        const items = node.items.map((n) => this.compile(n, scope));
        return (rt, frame) => checkList(items.map((ev) => ev(rt, frame)));
      }
      case 'ident': {
        const variable = this.lookup(node.name, scope);
        if (variable) return variable;
        const prop = findBareProperty(this.schema, node.name);
        if (!prop) return () => fail(`Unknown name "${node.name}"`);
        return tag(node, this.propertyReader(prop));
      }
      case 'prop': {
        const prop = findProperty(this.schema, node.name);
        if (!prop) return () => fail(`Unknown property "${node.name}"`);
        return tag(node, this.propertyReader(prop));
      }
      case 'unary': {
        const operand = this.compile(node.operand, scope);
        switch (node.op) {
          case 'not':
            return (rt, frame) => !truthy(operand(rt, frame));
          case '-':
            return tag(node, (rt, frame) => {
              const v = operand(rt, frame);
              if (v === null) return null;
              if (typeof v !== 'number') return fail(`"-" needs a number but got ${runtimeType(v)}`);
              return v === 0 ? 0 : -v;
            });
          default:
            return tag(node, (rt, frame) => {
              const v = operand(rt, frame);
              if (v !== null && typeof v !== 'number') return fail(`"+" needs a number but got ${runtimeType(v)}`);
              return v;
            });
        }
      }
      case 'binary': {
        const left = this.compile(node.left, scope);
        const right = this.compile(node.right, scope);
        if (node.op === 'and') return (rt, frame) => truthy(left(rt, frame)) && truthy(right(rt, frame));
        if (node.op === 'or') return (rt, frame) => truthy(left(rt, frame)) || truthy(right(rt, frame));
        const op = node.op;
        return tag(node, (rt, frame) => evalBinary(op, left(rt, frame), right(rt, frame), rt));
      }
      case 'conditional': {
        const test = this.compile(node.test, scope);
        const a = this.compile(node.consequent, scope);
        const b = this.compile(node.alternate, scope);
        return (rt, frame) => (truthy(test(rt, frame)) ? a(rt, frame) : b(rt, frame));
      }
      case 'let': {
        const names: string[] = [];
        const values: Ev[] = [];
        for (const binding of node.bindings) {
          values.push(this.compile(binding.value, [...scope, [...names]]));
          names.push(binding.name);
        }
        const body = this.compile(node.body, [...scope, names]);
        return (rt, parent) => {
          const frame: Frame = { values: [], parent };
          for (let i = 0; i < values.length; i++) frame.values[i] = values[i](rt, frame);
          return body(rt, frame);
        };
      }
      case 'call':
        return tag(node, this.compileCall(node, scope));
      default:
        return () => null;
    }
  }

  private compileCall(node: CallNode, scope: CScope): Ev {
    const def = lookupFunction(node.name);
    if (!def) return () => fail(`Unknown function "${node.name}"`);
    if (def.lambda) return this.compileLambda(def, node, scope);
    const args = node.args.map((a) => this.compile(a, scope));
    if (def.lazy) {
      const impl = def.lazy;
      return (rt, frame) => impl(args.map((ev): Thunk => () => ev(rt, frame)), rt);
    }
    const impl = def.eager as NonNullable<FunctionDef['eager']>;
    return (rt, frame) => impl(args.map((ev) => ev(rt, frame)), rt);
  }

  private compileLambda(def: FunctionDef, node: CallNode, scope: CScope): Ev {
    const impl = def.lambda as NonNullable<FunctionDef['lambda']>;
    const listEv = this.compile(node.args[0], scope);
    const body = node.args[1] ? this.compile(node.args[1], [...scope, ['current', 'index']]) : null;
    const rest = node.args.slice(2).map((a) => this.compile(a, scope));
    const name = def.name;
    return (rt, frame) => {
      const list = listArg(listEv(rt, frame), name);
      const fn = body
        ? (item: FormulaValue, index: number) => {
            rt.tick();
            return body(rt, { values: [item, index], parent: frame });
          }
        : null;
      return impl(list, fn, rest.map((ev) => ev(rt, frame)), rt);
    };
  }

  private propertyReader(prop: PropertyDef): Ev {
    if (prop.type === 'rollup') {
      const type = rollupType(prop.aggregation);
      return (rt) => {
        const raw = rt.env.computed?.(prop.id);
        return raw === undefined ? null : coerceExternal(raw, type, rt.tz);
      };
    }
    if (prop.type === 'formula') {
      const type = this.types.typeOf(prop).type;
      const schema = this.schema;
      return (rt, _frame) => {
        const raw = rt.env.computed?.(prop.id);
        if (raw !== undefined) return coerceExternal(raw, type, rt.tz);
        if (rt.stack.includes(prop.id)) fail(`Circular reference through "${prop.name}"`);
        if (rt.stack.length >= MAX_FORMULA_DEPTH) fail('Formulas reference each other too deeply');
        const compiled = compileFormula(prop.expression ?? '', schema, prop.id);
        if (!compiled.run) fail(`Formula "${prop.name}" has an error`);
        rt.stack.push(prop.id);
        try {
          return (compiled.run as Ev)(rt, null);
        } catch (e) {
          if (e instanceof FormulaRuntimeError) {
            const err = new FormulaRuntimeError(`In "${prop.name}": ${e.message}`);
            throw err;
          }
          throw e;
        } finally {
          rt.stack.pop();
        }
      };
    }
    return (rt) => {
      // Prefer the env's schema (fresh option names) when it still has the property.
      const current = rt.env.schema?.[prop.id] ?? prop;
      return readStoredProperty(current.type === prop.type ? current : prop, rt.env.row, rt.tz);
    };
  }
}

// --- Public API ---------------------------------------------------------------------------

const compileCache = new WeakMap<Schema, Map<string, CompiledFormula>>();
const MAX_CACHE_PER_SCHEMA = 500;

/**
 * Parses, type-checks and compiles a formula. Results are cached per schema object and
 * expression, so treat schema objects as immutable (replace, don't mutate, on change).
 */
export function compileFormula(expression: string, schema: Schema, propertyId?: string): CompiledFormula {
  let perSchema = compileCache.get(schema);
  if (!perSchema) {
    perSchema = new Map();
    compileCache.set(schema, perSchema);
  }
  const key = `${propertyId ?? ''}\u0000${expression}`;
  const cached = perSchema.get(key);
  if (cached) return cached;

  const types = new SchemaTypes(schema);
  const check = propertyId ? types.within(propertyId, () => checkWith(expression, types, propertyId)) : checkWith(expression, types);
  let run: Ev | null = null;
  if (check.ast && check.errors.length === 0) {
    try {
      run = new Compiler(schema, types).compile(check.ast, []);
    } catch (e) {
      check.errors.push({ message: e instanceof Error ? e.message : 'Could not compile formula', start: 0, end: expression.length });
    }
  }
  const compiled: CompiledFormula = {
    expression,
    ast: check.ast,
    type: check.type,
    resultType: check.errors.length ? null : check.resultType,
    errors: check.errors,
    timeDependent: check.ast ? callsTimeFunction(check.ast) || isTimeDependent(check.ast, schema) : false,
    dependencies: check.ast ? referencedProperties(check.ast, schema) : [],
    propertyId,
    run: check.errors.length ? null : run,
    schema,
  };
  if (perSchema.size >= MAX_CACHE_PER_SCHEMA) perSchema.delete(perSchema.keys().next().value as string);
  perSchema.set(key, compiled);
  return compiled;
}

/** Runs a compiled formula. Never throws: failures come back as `{ ok: false, error }`. */
export function evaluateFormula(compiled: CompiledFormula, env: FormulaEnv): FormulaResult {
  if (!compiled.run) {
    const first = compiled.errors[0];
    return first ? { ok: false, error: first.message, start: first.start, end: first.end } : { ok: false, error: 'Formula cannot be evaluated' };
  }
  try {
    const tz = safeTimeZone(env.timezone);
    const rt = createRuntime(env, tz);
    if (compiled.propertyId) rt.stack.push(compiled.propertyId);
    const value = compiled.run(rt, null);
    return { ok: true, value, type: runtimeType(value) };
  } catch (e) {
    if (e instanceof FormulaRuntimeError) return { ok: false, error: e.message, start: e.start, end: e.end };
    if (e instanceof RangeError) return { ok: false, error: 'Formula is too complex to evaluate' };
    return { ok: false, error: e instanceof Error ? e.message : 'Formula failed' };
  }
}

/** Parses, compiles and evaluates in one go (convenient for previews and tests). */
export function evaluateExpression(expression: string, env: FormulaEnv, propertyId?: string): FormulaResult {
  return evaluateFormula(compileFormula(expression, env.schema, propertyId), env);
}

export type RowFormulaEnv = Omit<FormulaEnv, 'row' | 'schema'>;

const planCache = new WeakMap<Schema, ReturnType<typeof evaluationOrder>>();

/** Evaluation plan per schema object (cached; treat schemas as immutable). */
function planFor(schema: Schema): ReturnType<typeof evaluationOrder> {
  let plan = planCache.get(schema);
  if (!plan) {
    plan = evaluationOrder(schema);
    planCache.set(schema, plan);
  }
  return plan;
}

/**
 * Evaluates every formula property of a row in dependency order. Each formula sees the
 * results of the formulas it references; rollup values come from `env.computed`.
 * Returns full results per property id (errors included).
 */
export function evaluateRowFormulasDetailed(row: FormulaEnv['row'], schema: Schema, env: RowFormulaEnv): Record<string, FormulaResult> {
  const plan = planFor(schema);
  const results: Record<string, FormulaResult> = {};
  const outer = env.computed;
  const rowEnv: FormulaEnv = {
    ...env,
    row,
    schema,
    computed: (id) => {
      const r = results[id];
      if (r) {
        if (r.ok) return r.value;
        throw new FormulaRuntimeError(`"${schema[id]?.name ?? id}" has an error`);
      }
      return outer?.(id);
    },
  };
  for (const id of plan.blocked) {
    const prop = schema[id];
    if (prop?.type === 'formula') {
      const cycle = plan.cycles.find((c) => c.includes(id));
      results[id] = {
        ok: false,
        error: cycle
          ? `Circular reference: ${cycle.map((p) => schema[p]?.name ?? p).join(' → ')}`
          : 'Depends on a formula with a circular reference',
      };
    }
  }
  for (const id of plan.order) {
    const prop = schema[id];
    if (prop?.type !== 'formula') continue;
    results[id] = evaluateFormula(compileFormula(prop.expression ?? '', schema, id), rowEnv);
  }
  return results;
}

/**
 * Evaluates every formula property of a row in dependency order and returns
 * `{ [propertyId]: value }`; formulas that fail are empty (`null`). Use
 * `evaluateRowFormulasDetailed` to see the errors.
 */
export function evaluateRowFormulas(row: FormulaEnv['row'], schema: Schema, env: RowFormulaEnv): Record<string, FormulaValue> {
  const detailed = evaluateRowFormulasDetailed(row, schema, env);
  const out: Record<string, FormulaValue> = {};
  for (const [id, r] of Object.entries(detailed)) out[id] = r.ok ? r.value : null;
  return out;
}

