/**
 * Regex guard for `test`, `replace` and `replaceAll`.
 *
 * JavaScript regexes backtrack and cannot be interrupted, so a "timeout" has to be enforced
 * before the regex runs. The guard combines a static pattern analysis with an input budget:
 *
 * 1. Patterns longer than MAX_PATTERN_LENGTH are rejected.
 * 2. Constructs that cause exponential backtracking are rejected:
 *    - nested quantifiers: a repeated group that itself contains a quantifier, e.g.
 *      `(a+)+`, `(a*)*`, `(\w+\s?)*`, `(a?){20}`;
 *    - a repeated group whose alternatives may start with the same character, e.g.
 *      `(a|aa)+`, `(\w|\d)*` (alternatives must begin with distinct literal characters;
 *      write `[\w-]+` instead of `(\w|-)+`);
 *    - backreferences (`\1`, `\k<name>`).
 * 3. Polynomial backtracking is bounded by capping the input length by the number of
 *    unbounded quantifiers (`*`, `+`, `{n,}`, or `{n,m}` spanning more than 10):
 *    0 → 10,000 characters, 1 → 5,000, 2 → 300, 3 → 80; more than 3 is rejected (the
 *    worst case grows roughly as length^(count + 1); these caps keep a worst-case match
 *    around 50 ms on a laptop). At most
 *    MAX_QUANTIFIERS quantifiers of any kind are allowed (each `?` doubles the worst case).
 *
 * Patterns are compiled without the `u` flag (as typed) and cached.
 */
import { FormulaRuntimeError } from './limits';

export const MAX_PATTERN_LENGTH = 300;
export const MAX_QUANTIFIERS = 16;
export const MAX_UNBOUNDED_QUANTIFIERS = 3;
/** Longest input per number of unbounded quantifiers (index = count). */
export const REGEX_INPUT_LIMITS: readonly number[] = [10_000, 5_000, 300, 80];

export type PatternAnalysis =
  | { ok: true; unbounded: number; quantifiers: number; maxInput: number }
  | { ok: false; reason: string };

interface GroupFrame {
  /** Contains a quantifier anywhere inside (repeat count > 1). */
  hasQuantifier: boolean;
  /** First-character signature of each alternative; null = unknown / possibly overlapping. */
  alternatives: (string | null)[];
  /** Whether the alternative being scanned has started. */
  altStarted: boolean;
  /** This group is the first atom of its parent's current alternative. */
  leading: boolean;
}

const SPECIAL = new Set(['.', '^', '$', '|', '(', ')', '[', ']', '{', '}', '*', '+', '?', '\\']);

/** Parses a `{n}`, `{n,}` or `{n,m}` quantifier at `i`; null when it is a literal brace. */
function braceQuantifier(p: string, i: number): { min: number; max: number; end: number } | null {
  const m = /^\{(\d+)(,(\d*))?\}/.exec(p.slice(i));
  if (!m) return null;
  const min = Number(m[1]);
  const max = m[2] === undefined ? min : m[3] === '' ? Infinity : Number(m[3]);
  return { min, max, end: i + m[0].length };
}

export function analyzePattern(pattern: string): PatternAnalysis {
  if (pattern.length > MAX_PATTERN_LENGTH) {
    return { ok: false, reason: `Pattern is too long (max ${MAX_PATTERN_LENGTH} characters)` };
  }
  const root: GroupFrame = { hasQuantifier: false, alternatives: [], altStarted: false, leading: false };
  const stack: GroupFrame[] = [root];
  let unbounded = 0;
  let quantifiers = 0;
  /** The previous atom was a group that just closed (its frame), or a plain atom (null). */
  let lastGroup: GroupFrame | null = null;
  let haveAtom = false;

  const top = () => stack[stack.length - 1];
  const startAtom = (signature: string | null) => {
    const f = top();
    if (!f.altStarted) {
      f.alternatives.push(signature);
      f.altStarted = true;
    }
  };

  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    // Quantifiers
    let q: { min: number; max: number; end: number } | null = null;
    if (ch === '*') q = { min: 0, max: Infinity, end: i + 1 };
    else if (ch === '+') q = { min: 1, max: Infinity, end: i + 1 };
    else if (ch === '?') q = { min: 0, max: 1, end: i + 1 };
    else if (ch === '{') q = braceQuantifier(pattern, i);
    if (q) {
      if (!haveAtom) return { ok: false, reason: 'Quantifier without anything to repeat' };
      quantifiers++;
      const isUnbounded = q.max === Infinity || q.max - q.min > 10;
      if (isUnbounded) unbounded++;
      if (lastGroup && q.max > 1) {
        if (lastGroup.hasQuantifier) {
          return { ok: false, reason: 'Nested repetition like (a+)+ can run forever; simplify the pattern' };
        }
        const alts = lastGroup.alternatives;
        if (alts.length > 1) {
          const known = alts.filter((a): a is string => a !== null);
          if (known.length !== alts.length || new Set(known).size !== known.length) {
            return { ok: false, reason: 'Repeated alternatives that can match the same text (like (a|ab)+) can run forever' };
          }
        }
      }
      top().hasQuantifier = true;
      i = q.end;
      if (pattern[i] === '?') i++; // lazy
      haveAtom = false;
      lastGroup = null;
      continue;
    }
    lastGroup = null;
    switch (ch) {
      case '\\': {
        const next = pattern[i + 1];
        if (next === undefined) return { ok: false, reason: 'Pattern ends with a lone backslash' };
        if (next >= '1' && next <= '9') return { ok: false, reason: 'Backreferences (\\1) are not supported' };
        if (next === 'k' && pattern[i + 2] === '<') return { ok: false, reason: 'Backreferences (\\k<name>) are not supported' };
        // Escaped literal characters keep a known signature; classes (\d, \w, ...) do not.
        const isClass = /[dDwWsSbBpP]/.test(next);
        startAtom(isClass ? null : next.toLowerCase());
        i += 2;
        if (next === 'x') i += 2;
        else if (next === 'u') i += 4;
        haveAtom = next !== 'b' && next !== 'B';
        break;
      }
      case '[': {
        startAtom(null);
        let j = i + 1;
        if (pattern[j] === '^') j++;
        if (pattern[j] === ']') j++;
        while (j < pattern.length && pattern[j] !== ']') j += pattern[j] === '\\' ? 2 : 1;
        if (j >= pattern.length) return { ok: false, reason: 'Unclosed character class "["' };
        i = j + 1;
        haveAtom = true;
        break;
      }
      case '(': {
        let j = i + 1;
        let lookaround = false;
        if (pattern[j] === '?') {
          if (pattern[j + 1] === ':') j += 2;
          else if (pattern[j + 1] === '=' || pattern[j + 1] === '!') {
            j += 2;
            lookaround = true;
          } else if (pattern[j + 1] === '<' && (pattern[j + 2] === '=' || pattern[j + 2] === '!')) {
            j += 3;
            lookaround = true;
          } else if (pattern[j + 1] === '<') {
            const close = pattern.indexOf('>', j);
            if (close === -1) return { ok: false, reason: 'Unclosed group name' };
            j = close + 1;
          } else return { ok: false, reason: 'Unsupported group syntax "(?"' };
        }
        const leading = !lookaround && !top().altStarted;
        startAtom(null);
        stack.push({ hasQuantifier: false, alternatives: [], altStarted: false, leading });
        i = j;
        haveAtom = false;
        break;
      }
      case ')': {
        if (stack.length === 1) return { ok: false, reason: 'Unmatched ")"' };
        const frame = stack.pop() as GroupFrame;
        if (!frame.altStarted) frame.alternatives.push(null); // empty alternative
        if (frame.hasQuantifier) top().hasQuantifier = true;
        // The group's own first-character signature replaces the null placeholder.
        const parent = top();
        if (frame.leading && frame.alternatives.length === 1 && frame.alternatives[0] !== null) {
          parent.alternatives[parent.alternatives.length - 1] = frame.alternatives[0];
        }
        lastGroup = frame;
        haveAtom = true;
        i++;
        break;
      }
      case '|': {
        const f = top();
        if (!f.altStarted) f.alternatives.push(null);
        f.altStarted = false;
        haveAtom = false;
        i++;
        break;
      }
      case '^':
      case '$':
        haveAtom = false;
        i++;
        break;
      case '.':
        startAtom(null);
        haveAtom = true;
        i++;
        break;
      default:
        startAtom(SPECIAL.has(ch) ? null : ch.toLowerCase());
        haveAtom = true;
        i++;
    }
  }
  if (stack.length > 1) return { ok: false, reason: 'Unclosed group "("' };
  if (quantifiers > MAX_QUANTIFIERS) return { ok: false, reason: `Pattern has too many quantifiers (max ${MAX_QUANTIFIERS})` };
  if (unbounded > MAX_UNBOUNDED_QUANTIFIERS) {
    return { ok: false, reason: `Pattern has too many open-ended repeats like * or + (max ${MAX_UNBOUNDED_QUANTIFIERS})` };
  }
  return { ok: true, unbounded, quantifiers, maxInput: REGEX_INPUT_LIMITS[unbounded] };
}

/** Validates a pattern without running it: null when usable, else the reason. */
export function validatePattern(pattern: string): string | null {
  const analysis = analyzePattern(pattern);
  if (!analysis.ok) return analysis.reason;
  try {
    new RegExp(pattern);
  } catch (e) {
    return `Invalid pattern: ${e instanceof Error ? e.message.replace(/^Invalid regular expression: /, '') : String(e)}`;
  }
  return null;
}

const cache = new Map<string, { regex: RegExp; maxInput: number } | { error: string }>();
const CACHE_SIZE = 200;

/**
 * A guarded RegExp for running `pattern` against `input`. Throws FormulaRuntimeError when
 * the pattern is unsafe or invalid, or the input exceeds the pattern's budget.
 */
export function guardedRegExp(pattern: string, global: boolean, input: string): RegExp {
  const key = `${global ? 'g' : ''}/${pattern}`;
  let entry = cache.get(key);
  if (!entry) {
    const analysis = analyzePattern(pattern);
    if (!analysis.ok) entry = { error: analysis.reason };
    else {
      try {
        entry = { regex: new RegExp(pattern, global ? 'g' : ''), maxInput: analysis.maxInput };
      } catch (e) {
        entry = { error: `Invalid pattern: ${e instanceof Error ? e.message.replace(/^Invalid regular expression: /, '') : String(e)}` };
      }
    }
    if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value as string);
    cache.set(key, entry);
  }
  if ('error' in entry) throw new FormulaRuntimeError(entry.error);
  if (input.length > entry.maxInput) {
    throw new FormulaRuntimeError(`Text is too long for this pattern (${input.length} > ${entry.maxInput} characters)`);
  }
  entry.regex.lastIndex = 0;
  return entry.regex;
}
