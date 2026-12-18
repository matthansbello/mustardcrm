/**
 * Formula AST. Every node carries `start`/`end` offsets into the source expression
 * (`end` is exclusive), so the editor can underline errors precisely.
 */

export interface SourceRange {
  start: number;
  end: number;
}

/** A parse, type or evaluation error located in the source expression. */
export interface FormulaError extends SourceRange {
  message: string;
}

export type BinaryOp = '+' | '-' | '*' | '/' | '%' | '^' | '==' | '!=' | '<' | '<=' | '>' | '>=' | 'and' | 'or';
export type UnaryOp = '-' | '+' | 'not';

export interface NumberNode extends SourceRange {
  kind: 'number';
  value: number;
}

export interface StringNode extends SourceRange {
  kind: 'string';
  value: string;
}

export interface BooleanNode extends SourceRange {
  kind: 'boolean';
  value: boolean;
}

export interface ListNode extends SourceRange {
  kind: 'list';
  items: FormulaNode[];
}

/** A bare name: a `let`/`lets` variable, `current`/`index` in a lambda, or a property name. */
export interface IdentNode extends SourceRange {
  kind: 'ident';
  name: string;
}

/** `prop("Name")`. `nameStart`/`nameEnd` cover the quoted name. */
export interface PropNode extends SourceRange {
  kind: 'prop';
  name: string;
  nameStart: number;
  nameEnd: number;
}

export interface UnaryNode extends SourceRange {
  kind: 'unary';
  op: UnaryOp;
  operand: FormulaNode;
}

export interface BinaryNode extends SourceRange {
  kind: 'binary';
  op: BinaryOp;
  left: FormulaNode;
  right: FormulaNode;
}

export interface ConditionalNode extends SourceRange {
  kind: 'conditional';
  test: FormulaNode;
  consequent: FormulaNode;
  alternate: FormulaNode;
}

/**
 * `f(a, b)` or method syntax `a.f(b)`. For method calls the receiver is `args[0]` and
 * `method` is true, so the two forms are interchangeable everywhere after parsing.
 */
export interface CallNode extends SourceRange {
  kind: 'call';
  name: string;
  nameStart: number;
  nameEnd: number;
  args: FormulaNode[];
  method: boolean;
}

export interface LetBinding extends SourceRange {
  name: string;
  value: FormulaNode;
}

/** `let(name, value, body)` and `lets(n1, v1, n2, v2, ..., body)`. */
export interface LetNode extends SourceRange {
  kind: 'let';
  bindings: LetBinding[];
  body: FormulaNode;
}

export type FormulaNode =
  | NumberNode
  | StringNode
  | BooleanNode
  | ListNode
  | IdentNode
  | PropNode
  | UnaryNode
  | BinaryNode
  | ConditionalNode
  | CallNode
  | LetNode;

/** Direct children of a node, in source order. */
export function childNodes(node: FormulaNode): FormulaNode[] {
  switch (node.kind) {
    case 'list':
      return node.items;
    case 'unary':
      return [node.operand];
    case 'binary':
      return [node.left, node.right];
    case 'conditional':
      return [node.test, node.consequent, node.alternate];
    case 'call':
      return node.args;
    case 'let':
      return [...node.bindings.map((b) => b.value), node.body];
    default:
      return [];
  }
}

/** Visits every node depth-first (pre-order). Return `false` from `visit` to skip children. */
export function walk(node: FormulaNode, visit: (node: FormulaNode) => boolean | void): void {
  if (visit(node) === false) return;
  for (const child of childNodes(node)) walk(child, visit);
}
