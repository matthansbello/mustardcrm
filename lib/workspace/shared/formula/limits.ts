/**
 * Hard limits that keep a formula from doing runaway work. A formula runs in the browser,
 * in Next route handlers and in Cloud Functions over thousands of rows, so every limit is
 * enforced by throwing a FormulaRuntimeError that `evaluateFormula` turns into
 * `{ ok: false }` — evaluation never throws to the caller.
 */

/** Longest expression the parser accepts (characters). */
export const MAX_EXPRESSION_LENGTH = 10_000;
/** Deepest nesting of sub-expressions the parser accepts (guards the JS call stack). */
export const MAX_NESTING_DEPTH = 128;
/** Longest list a formula may build or receive. */
export const MAX_LIST_SIZE = 10_000;
/** Longest text a formula may build (characters). */
export const MAX_TEXT_LENGTH = 100_000;
/** Evaluation steps (one per evaluated node, plus one per lambda item) per `evaluateFormula`. */
export const MAX_STEPS = 1_000_000;
/** Longest chain of formula → formula references followed at runtime. */
export const MAX_FORMULA_DEPTH = 32;

export class FormulaRuntimeError extends Error {
  /** Source range of the innermost call or operator that failed, when known. */
  start?: number;
  end?: number;

  constructor(message: string) {
    super(message);
    this.name = 'FormulaRuntimeError';
  }
}
