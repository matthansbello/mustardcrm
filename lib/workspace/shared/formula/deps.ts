/**
 * Dependency analysis: which properties a formula reads, the dependency graph across
 * formula and rollup properties, cycle detection, evaluation order and time dependence.
 */
import type { PropertyDef } from '../types';
import { childNodes, type FormulaNode } from './ast';
import { findBareProperty, findProperty, type Schema } from './checker';
import { lookupFunction } from './functions';
import { parseFormula } from './parser';

/** Property ids a formula AST reads directly (bare names respect `let`/lambda scoping). */
export function referencedProperties(ast: FormulaNode, schema: Schema): string[] {
  const out = new Set<string>();
  const visit = (node: FormulaNode, bound: ReadonlySet<string>): void => {
    switch (node.kind) {
      case 'ident': {
        if (bound.has(node.name)) return;
        const prop = findBareProperty(schema, node.name);
        if (prop) out.add(prop.id);
        return;
      }
      case 'prop': {
        const prop = findProperty(schema, node.name);
        if (prop) out.add(prop.id);
        return;
      }
      case 'let': {
        let inner = bound;
        for (const b of node.bindings) {
          visit(b.value, inner);
          inner = new Set(inner).add(b.name);
        }
        visit(node.body, inner);
        return;
      }
      case 'call': {
        const def = lookupFunction(node.name);
        node.args.forEach((arg, i) => {
          const param = def?.params[Math.min(i, def.params.length - 1)];
          visit(arg, param?.lambda && i > 0 ? new Set(bound).add('current').add('index') : bound);
        });
        return;
      }
      default:
        for (const child of childNodes(node)) visit(child, bound);
    }
  };
  visit(ast, new Set());
  return [...out];
}

/** True when the AST itself calls a time-dependent function (now, today). */
export function callsTimeFunction(ast: FormulaNode): boolean {
  if (ast.kind === 'call' && lookupFunction(ast.name)?.timeDependent) return true;
  return childNodes(ast).some(callsTimeFunction);
}

function astOf(input: string | FormulaNode): FormulaNode | null {
  return typeof input === 'string' ? parseFormula(input).ast : input;
}

/**
 * Whether a formula depends on the current time (`now()`, `today()`), directly or — when
 * a schema is given — through other formula properties it references. Such formulas are
 * flagged "time-dependent" and re-evaluated by the nightly job.
 */
export function isTimeDependent(input: string | FormulaNode, schema?: Schema): boolean {
  const ast = astOf(input);
  if (!ast) return false;
  if (callsTimeFunction(ast)) return true;
  if (!schema) return false;
  const seen = new Set<string>();
  const stack = referencedProperties(ast, schema);
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    const prop = schema[id];
    if (prop?.type !== 'formula') continue;
    const inner = parseFormula(prop.expression ?? '').ast;
    if (!inner) continue;
    if (callsTimeFunction(inner)) return true;
    stack.push(...referencedProperties(inner, schema));
  }
  return false;
}

function isComputed(prop: PropertyDef | undefined): boolean {
  return prop?.type === 'formula' || prop?.type === 'rollup';
}

/**
 * Direct dependencies of every formula and rollup property: the ids of the properties it
 * reads (any type). Rollups depend on their relation property and, when it lives in the
 * same schema (self-relations), on the rolled-up property.
 */
export function formulaDependencies(schema: Schema): Record<string, string[]> {
  const deps: Record<string, string[]> = {};
  for (const prop of Object.values(schema)) {
    if (prop.type === 'formula') {
      const ast = parseFormula(prop.expression ?? '').ast;
      deps[prop.id] = ast ? referencedProperties(ast, schema) : [];
    } else if (prop.type === 'rollup') {
      deps[prop.id] = [prop.relationPropertyId, prop.targetPropertyId].filter((id, i, all) => !!schema[id] && all.indexOf(id) === i);
    }
  }
  return deps;
}

/** Computed-to-computed edges only (what matters for ordering and cycles). */
function computedGraph(schema: Schema): Map<string, string[]> {
  const deps = formulaDependencies(schema);
  const ids = Object.keys(deps).sort();
  return new Map(ids.map((id) => [id, deps[id].filter((d) => isComputed(schema[d])).sort()]));
}

/** Strongly connected components (Tarjan), each sorted; only cyclic ones are returned. */
function cyclicComponents(graph: Map<string, string[]>): string[][] {
  let counter = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out: string[][] = [];

  const strong = (v: string) => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!index.has(w)) {
        strong(w);
        low.set(v, Math.min(low.get(v) as number, low.get(w) as number));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) as number, index.get(w) as number));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop() as string;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      const selfLoop = comp.length === 1 && (graph.get(v) ?? []).includes(v);
      if (comp.length > 1 || selfLoop) out.push(comp.sort());
    }
  };
  for (const v of graph.keys()) if (!index.has(v)) strong(v);
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

/** One concrete cycle path inside a component, starting and ending at its first id. */
function cyclePath(component: string[], graph: Map<string, string[]>): string[] {
  const members = new Set(component);
  const startId = component[0];
  const path: string[] = [startId];
  const visited = new Set<string>();
  const dfs = (v: string): boolean => {
    for (const w of graph.get(v) ?? []) {
      if (!members.has(w)) continue;
      if (w === startId) {
        path.push(w);
        return true;
      }
      if (visited.has(w)) continue;
      visited.add(w);
      path.push(w);
      if (dfs(w)) return true;
      path.pop();
    }
    return false;
  };
  dfs(startId);
  return path;
}

/**
 * Cycles among formula and rollup properties. Each cycle is a path of property ids that
 * starts and ends with the same id, e.g. `['a', 'b', 'a']` (a self-reference is
 * `['a', 'a']`). One path is reported per strongly connected component.
 */
export function detectCycles(schema: Schema): string[][] {
  const graph = computedGraph(schema);
  return cyclicComponents(graph).map((c) => cyclePath(c, graph));
}

export interface EvaluationPlan {
  /** Formula and rollup property ids, each after everything it depends on. */
  order: string[];
  /** Cycle paths (see detectCycles). */
  cycles: string[][];
  /** Ids that are on a cycle or depend on one; they cannot be evaluated. */
  blocked: string[];
}

/** Topological evaluation order of computed properties (Kahn's algorithm, stable by id). */
export function evaluationOrder(schema: Schema): EvaluationPlan {
  const graph = computedGraph(schema);
  const components = cyclicComponents(graph);
  const cycles = components.map((c) => cyclePath(c, graph));
  const blocked = new Set(components.flat());
  // Anything depending (transitively) on a blocked node is blocked too.
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, deps] of graph) {
      if (!blocked.has(id) && deps.some((d) => blocked.has(d))) {
        blocked.add(id);
        changed = true;
      }
    }
  }
  const remaining = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const [id, deps] of graph) {
    if (blocked.has(id)) continue;
    remaining.set(id, deps.length);
    for (const d of deps) dependents.set(d, [...(dependents.get(d) ?? []), id]);
  }
  const ready = [...remaining].filter(([, n]) => n === 0).map(([id]) => id).sort();
  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift() as string;
    order.push(id);
    for (const dep of dependents.get(id) ?? []) {
      const left = (remaining.get(dep) as number) - 1;
      remaining.set(dep, left);
      if (left === 0) {
        ready.push(dep);
        ready.sort();
      }
    }
  }
  return { order, cycles, blocked: [...blocked].sort() };
}
