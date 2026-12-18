/**
 * Formula lexer. Produces a flat token list with source offsets.
 *
 * - Numbers: `12`, `1.5`, `.5`, `1e3`, `2.5E-2`. A `.` is only part of a number when a digit
 *   follows, so `2.pow(3)` is the number 2 followed by a method call.
 * - Strings: `"..."` or `'...'` with escapes `\" \' \\ \n \t \r \uXXXX`.
 * - Identifiers: a letter (any script) or `_`, then letters, digits or `_`.
 * - Keywords: `true false and or not`.
 * - Comments: `/* ... *\/` are skipped.
 */
import type { FormulaError } from './ast';

export type TokenKind = 'number' | 'string' | 'ident' | 'keyword' | 'punct' | 'eof';

export interface Token {
  kind: TokenKind;
  /** Source text for punct/ident/keyword; decoded value for strings; source for numbers. */
  value: string;
  /** Parsed value for number tokens. */
  num?: number;
  start: number;
  end: number;
}

export const KEYWORDS: ReadonlySet<string> = new Set(['true', 'false', 'and', 'or', 'not']);

const PUNCT_2 = ['==', '!=', '>=', '<=', '&&', '||'];
const PUNCT_1 = ['+', '-', '*', '/', '%', '^', '>', '<', '!', '?', ':', '(', ')', '[', ']', ',', '.', '='];

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

// Built at runtime so the `u` flag / \p{…} escapes don't depend on the TS target.
const UNICODE_LETTER = new RegExp('[\\p{L}\\p{Mn}\\p{Mc}]', 'u');

export function isIdentStart(ch: string): boolean {
  if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') return true;
  return ch > '\u007f' && UNICODE_LETTER.test(ch);
}

export function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

export interface LexResult {
  tokens: Token[];
  error: FormulaError | null;
}

export function tokenize(source: string): LexResult {
  const tokens: Token[] = [];
  let i = 0;
  const n = source.length;
  const fail = (message: string, start: number, end: number): LexResult => ({
    tokens,
    error: { message, start, end: Math.max(end, start + 1) },
  });

  while (i < n) {
    const ch = source[i];
    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\u00a0') {
      i++;
      continue;
    }
    // Comments
    if (ch === '/' && source[i + 1] === '*') {
      const close = source.indexOf('*/', i + 2);
      if (close === -1) return fail('Unterminated comment', i, n);
      i = close + 2;
      continue;
    }
    // Numbers
    if (isDigit(ch) || (ch === '.' && isDigit(source[i + 1] ?? ''))) {
      const start = i;
      while (i < n && isDigit(source[i])) i++;
      if (source[i] === '.' && isDigit(source[i + 1] ?? '')) {
        i++;
        while (i < n && isDigit(source[i])) i++;
      }
      if ((source[i] === 'e' || source[i] === 'E') && (isDigit(source[i + 1] ?? '') || ((source[i + 1] === '+' || source[i + 1] === '-') && isDigit(source[i + 2] ?? '')))) {
        i += 2;
        while (i < n && isDigit(source[i])) i++;
      }
      const text = source.slice(start, i);
      if (i < n && isIdentStart(source[i])) return fail(`Invalid number "${text}${source[i]}"`, start, i + 1);
      tokens.push({ kind: 'number', value: text, num: Number(text), start, end: i });
      continue;
    }
    // Strings
    if (ch === '"' || ch === "'" || ch === '\u201c') {
      const quote = ch === '\u201c' ? '\u201d' : ch;
      const start = i;
      i++;
      let out = '';
      let closed = false;
      while (i < n) {
        const c = source[i];
        if (c === quote) {
          closed = true;
          i++;
          break;
        }
        if (c === '\\') {
          const next = source[i + 1];
          if (next === undefined) break;
          i += 2;
          switch (next) {
            case 'n':
              out += '\n';
              break;
            case 't':
              out += '\t';
              break;
            case 'r':
              out += '\r';
              break;
            case 'u': {
              const hex = source.slice(i, i + 4);
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) return fail('Invalid \\u escape (expected 4 hex digits)', i - 2, i + 4);
              out += String.fromCharCode(parseInt(hex, 16));
              i += 4;
              break;
            }
            default:
              out += next;
          }
          continue;
        }
        out += c;
        i++;
      }
      if (!closed) return fail('Unterminated text: missing closing quote', start, n);
      tokens.push({ kind: 'string', value: out, start, end: i });
      continue;
    }
    // Identifiers and keywords
    if (isIdentStart(ch)) {
      const start = i;
      i++;
      while (i < n && isIdentPart(source[i])) i++;
      const word = source.slice(start, i);
      tokens.push({ kind: KEYWORDS.has(word) ? 'keyword' : 'ident', value: word, start, end: i });
      continue;
    }
    // Punctuation
    const two = source.slice(i, i + 2);
    if (PUNCT_2.includes(two)) {
      tokens.push({ kind: 'punct', value: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }
    if (PUNCT_1.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch, start: i, end: i + 1 });
      i++;
      continue;
    }
    if (ch === '\u2260' || ch === '\u2264' || ch === '\u2265') {
      const map: Record<string, string> = { '\u2260': '!=', '\u2264': '<=', '\u2265': '>=' };
      tokens.push({ kind: 'punct', value: map[ch], start: i, end: i + 1 });
      i++;
      continue;
    }
    return fail(`Unexpected character "${ch}"`, i, i + 1);
  }
  tokens.push({ kind: 'eof', value: '', start: n, end: n });
  return { tokens, error: null };
}
