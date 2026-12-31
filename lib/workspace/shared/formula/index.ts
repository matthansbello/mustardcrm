/**
 * Mustard Workspace formula engine (notionprd.md §9.1). Pure TypeScript — safe in the
 * browser, Next route handlers and Cloud Functions. Never uses `eval` / `new Function`.
 *
 * Pipeline: `parseFormula` (lexer + Pratt parser → AST with source ranges) →
 * `checkFormula` (static types, errors with ranges) → `compileFormula` (closure tree) →
 * `evaluateFormula(compiled, env)` (never throws).
 *
 * ## Syntax
 * - Literals: `42`, `1.5e3`, `"text"` / `'text'`, `true`, `false`, lists `[1, 2, 3]`.
 *   Dates come from functions (`now()`, `today()`, `parseDate("2026-01-31")`, properties).
 * - Properties: `prop("Due date")` (by name; falls back to property id, then a
 *   case-insensitive name match).
 * - **Bare identifiers** resolve in this order: (1) a variable bound by `let`/`lets`, or
 *   `current`/`index` inside a list function; (2) a property whose name is exactly the
 *   identifier (case-sensitive) — so `Price * Qty` works for properties named "Price" and
 *   "Qty"; (3) otherwise it is an error. Property names with spaces or symbols need
 *   `prop("…")`. Variables shadow properties.
 * - Operators (loosest first): `? :`, `or`/`||`, `and`/`&&`, `not x`, `== !=`,
 *   `< <= > >=`, `+ -`, `* / %`, unary `- + !`, `^` (right-assoc; `-2^2` = -4), calls.
 * - Method syntax: `x.f(a)` is `f(x, a)`; `x.f` is `f(x)`.
 * - `let(name, value, expr)`, `lets(a, 1, b, a + 1, a + b)`.
 * - List functions `map filter find findIndex some every count sort` evaluate their second
 *   argument per item with `current` (the item) and `index` (0-based) bound. Nested list
 *   functions rebind `current`; use `let` to keep an outer item.
 * - Comments: `/* … *\/`.
 *
 * ## Types
 * number, text, boolean, date, person, page, list (with element type), empty, and `any`
 * (unknown statically; checked at runtime). Property types map as: title/text/url/email/
 * phone/select/status → text; multi_select/files → list of text; number/unique_id →
 * number; checkbox → boolean; date/created_time/last_edited_time → date; person → list of
 * person; created_by/last_edited_by → person; relation → list of page; rollup → number
 * (date for earliest/latest, list for show_original); formula → its own checked type.
 *
 * ## Empty values
 * Empty is `null`. Arithmetic, math and date functions propagate empty; `+` with text joins
 * (empty as ''); text functions read empty as '', list functions as []; ordering
 * comparisons with empty are false; `empty == empty` is true. `empty(x)` is true for empty,
 * "", [] and 0. Non-finite results (division by zero, sqrt(-1)) are empty.
 *
 * ## Dates and time zones
 * Dates are instants; every calendar computation (year/month/week/day, dateAdd by days or
 * more, dateBetween in days or more, formatDate, today) uses `env.timezone` (default
 * Africa/Lagos). A stored plain date (`2026-01-31`) is midnight of that day in the formula
 * time zone, so it never shifts day. `day()` is the ISO weekday (1 = Monday … 7 = Sunday)
 * as in Notion; `date()` is the day of the month. `formatDate` tokens: see FORMAT_TOKENS.
 *
 * ## Limits
 * Expressions ≤ 10,000 characters and 128 levels of nesting; lists ≤ 10,000 items; text ≤
 * 100,000 characters; ≤ 1,000,000 evaluation steps; formula → formula chains ≤ 32. Regex
 * functions use a static guard (see regex.ts): nested quantifiers, overlapping repeated
 * alternatives and backreferences are rejected, and input length is capped by the number
 * of open-ended quantifiers (10,000 / 5,000 / 300 / 80 characters for 0 / 1 / 2 / 3).
 */
export type { FormulaNode, FormulaError, SourceRange, BinaryOp, UnaryOp } from './ast';
export { walk, childNodes } from './ast';
export { parseFormula, type ParseResult } from './parser';
export { tokenize, type Token, type TokenKind } from './lexer';
export {
  T,
  listOf,
  typeToString,
  toFormulaType,
  propertyType,
  rollupType,
  unify,
  type FType,
  type ScalarKind,
} from './ftypes';
export { checkFormula, findProperty, findBareProperty, type CheckResult, type Schema } from './checker';
export {
  compileFormula,
  evaluateFormula,
  evaluateExpression,
  evaluateRowFormulas,
  evaluateRowFormulasDetailed,
  type CompiledFormula,
  type FormulaResult,
  type RowFormulaEnv,
} from './evaluator';
export type { FormulaEnv } from './runtime';
export {
  formulaDependencies,
  detectCycles,
  evaluationOrder,
  isTimeDependent,
  referencedProperties,
  type EvaluationPlan,
} from './deps';
export {
  FORMULA_FUNCTIONS,
  lookupFunction,
  type FormulaFunctionInfo,
  type FunctionCategory,
} from './functions';
export {
  formulaValueToPropertyText,
  formulaValueToQueryValue,
  coerceExternal,
  runtimeType,
  isEmpty,
  valuesEqual,
  compareValues,
  makeDate,
  isDate,
  isPerson,
  isPage,
  type FormulaValue,
  type FormulaDate,
  type FormulaPerson,
  type FormulaPage,
  type FormulaQueryValue,
  type DisplayOptions,
} from './values';
export { FORMAT_TOKENS, DATE_UNITS, type DateUnit } from './time';
export { analyzePattern, validatePattern, MAX_PATTERN_LENGTH, REGEX_INPUT_LIMITS } from './regex';
export {
  MAX_EXPRESSION_LENGTH,
  MAX_NESTING_DEPTH,
  MAX_LIST_SIZE,
  MAX_TEXT_LENGTH,
  MAX_STEPS,
  MAX_FORMULA_DEPTH,
} from './limits';
export {
  applyFormulas,
  evaluateRow,
  formulaProperties,
  hasFormulas,
  formulaSchemaProblems,
  formulaResultDef,
  formulaPropertyValue,
  formulaQuerySchema,
  inferType,
  computeFormulaCache,
  formulaCacheUpdate,
  formulaInputsChanged,
  formulaSchemaSignature,
  rollupsUsedByFormulas,
  withCachedFormulas,
  cachedFormulaRow,
  stableStringify,
  type FormulaDef,
  type ApplyFormulasOptions,
  type AppliedFormulas,
  type FormulaCache,
} from './apply';
