/** Number formatting shared by table cells and footer calculations. */
import type { Currency, PropertyDef } from '../types';

export type NumberPropertyDef = Extract<PropertyDef, { type: 'number' }>;

export const CURRENCY_SYMBOL: Record<Currency, string> = { NGN: '₦', USD: '$', GBP: '£', EUR: '€' };

const cache = new Map<string, Intl.NumberFormat>();

function nf(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let f = cache.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, options);
    cache.set(key, f);
  }
  return f;
}

function clampDecimals(d: number | undefined): number | undefined {
  if (d === undefined || d === null || !Number.isFinite(d)) return undefined;
  return Math.min(10, Math.max(0, Math.floor(d)));
}

/**
 * Formats a number property value.
 * - `number`: grouped digits, up to 10 decimals unless `decimals` is set (`1,234.5`).
 * - `percent`: the stored value is a ratio, as in Notion (`0.25` → `25%`), up to 2 decimals.
 * - `currency`: symbol per currency (default NGN, `₦1,234.50`); `en-NG` locale for NGN.
 * `decimals` (0–10) fixes the number of fraction digits for every format.
 * Non-finite input returns ''.
 */
export function formatNumber(value: number, prop: Pick<NumberPropertyDef, 'format' | 'currency' | 'decimals'>): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';
  const decimals = clampDecimals(prop.decimals);
  const fixed: Intl.NumberFormatOptions =
    decimals === undefined ? {} : { minimumFractionDigits: decimals, maximumFractionDigits: decimals };
  switch (prop.format) {
    case 'percent':
      return nf('en-US', { style: 'percent', maximumFractionDigits: 2, ...fixed }).format(value);
    case 'currency': {
      const currency: Currency = prop.currency ?? 'NGN';
      return nf(currency === 'NGN' ? 'en-NG' : 'en-US', { style: 'currency', currency, ...fixed }).format(value);
    }
    default:
      return nf('en-US', { maximumFractionDigits: 10, ...fixed }).format(value);
  }
}

/** Plain grouped number with at most `maxDecimals` decimals (`1,234.57`). */
export function formatPlainNumber(value: number, maxDecimals = 2): string {
  if (!Number.isFinite(value)) return '';
  return nf('en-US', { maximumFractionDigits: maxDecimals }).format(value);
}

/** Percentage (0–100 scale) with 0–1 decimals: `33.3%`, `50%`. */
export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return '';
  return `${nf('en-US', { maximumFractionDigits: 1 }).format(percent)}%`;
}
