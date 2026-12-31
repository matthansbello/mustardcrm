/**
 * CSV ⇄ database rows for imports and the workspace export (pure).
 *
 * Import reuses the Sheets column detection (google/sheetsMapping.ts): numbers, dates,
 * checkboxes, emails, URLs, phones, select / multi-select. Export writes *values*, not
 * display text, so a CSV exported here imports back to the same data:
 *  - numbers as plain numbers (no currency symbol / thousands separators),
 *  - dates as ISO `YYYY-MM-DD` (or `YYYY-MM-DD HH:mm`), ranges as `start → end`,
 *  - checkboxes as Yes / No, multi-select as `a, b`.
 * Cells starting with = + - @ (except plain numbers) get a leading ' so spreadsheet apps don't
 * run them as formulas; import strips that guard again.
 */
import Papa from 'papaparse';
import { getRowValue, valueToText, type QueryContext } from '../../shared/query';
import type { PropertyDef, PropertyValue, RowRecord } from '../../shared/types';
import { buildSchema, detectColumns, detectOne, parseDate, sheetRowsToRows, type DetectedColumn, type ImportSchema } from '../google/sheetsMapping';

/** Formula-looking cells, but not plain (negative) numbers like -5 or +2.5. */
const FORMULA = /^(?![-+]?\d[\d.,]*%?$)[=+\-@\t\r]/;
const GUARDED = /^'(?=[=+\-@\t\r])/;
const RANGE = /\s+(?:→|->)\s+/;

export function parseCsv(text: string): string[][] {
  const parsed = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { header: false, skipEmptyLines: 'greedy' });
  return parsed.data.map((row) => row.map((cell) => String(cell ?? '').replace(GUARDED, '')));
}

export interface CsvDatabase {
  columns: DetectedColumn[];
  schema: ImportSchema;
  header: string[];
  /** Raw cells per row (same order as `rows`). */
  cells: string[][];
  rows: { title: string; properties: Record<string, PropertyValue> }[];
}

/**
 * CSV text → typed database schema + rows. `titleColumn` forces the title column (Notion
 * exports always put the title first); otherwise it's detected.
 */
export function csvToDatabase(text: string, opts: { titleColumn?: number; maxRows?: number } = {}): CsvDatabase {
  const [header = [], ...body] = parseCsv(text);
  const cells = body.filter((r) => r.some((v) => v.trim()));
  if (opts.maxRows !== undefined && cells.length > opts.maxRows) {
    throw new Error(`has more than ${opts.maxRows} rows`);
  }
  let columns = detectColumns(header, cells);
  if (opts.titleColumn !== undefined && columns[opts.titleColumn] && columns[opts.titleColumn].type !== 'title') {
    columns = columns.map((c) => {
      if (c.index === opts.titleColumn) return { index: c.index, name: c.name, type: 'title' };
      if (c.type === 'title') return detectOne(c.index, c.name, cells.map((r) => String(r[c.index] ?? '')));
      return c;
    });
  }
  // Date columns holding ranges ("start → end", as exported here and by Notion).
  const ranged = new Set<number>();
  columns = columns.map((c) => {
    if (c.type !== 'text') return c;
    const filled = cells.map((r) => String(r[c.index] ?? '').trim()).filter(Boolean);
    if (!filled.length || !filled.some((v) => RANGE.test(v))) return c;
    const parts = filled.flatMap((v) => v.split(RANGE).map((x) => x.trim()));
    const parsed = parts.map((v) => parseDate(v, 'dmy'));
    if (!parsed.every(Boolean)) return c;
    ranged.add(c.index);
    return { index: c.index, name: c.name, type: 'date', dateOrder: 'dmy', includeTime: parsed.some((d) => d!.includes('T')) };
  });
  const schema = buildSchema(columns);
  const rows = sheetRowsToRows(columns, schema, cells);
  if (ranged.size) {
    const live = cells.filter((r) => r.some((v) => String(v ?? '').trim()));
    live.forEach((r, i) => {
      for (const idx of ranged) {
        const raw = String(r[idx] ?? '').trim();
        if (!RANGE.test(raw)) continue;
        const [a, b] = raw.split(RANGE).map((x) => parseDate(x.trim(), 'dmy'));
        if (a && b) rows[i].properties[schema.columnProperty.get(idx)!] = { start: a, end: b };
      }
    });
  }
  return { columns, schema, header, cells, rows };
}

function dateText(v: unknown): string {
  if (!v) return '';
  const fmt = (s: string) => s.replace('T', ' ').replace(/(:\d{2}):\d{2}(\.\d+)?Z?$/, '$1');
  if (typeof v === 'string') return fmt(v);
  const d = v as { start?: string; end?: string | null };
  if (!d.start) return '';
  return d.end ? `${fmt(d.start)} → ${fmt(d.end)}` : fmt(d.start);
}

/** One cell of the data export. */
export function cellText(row: RowRecord, prop: PropertyDef, ctx: Pick<QueryContext, 'userName' | 'pageTitle' | 'timezone'>): string {
  if (prop.type === 'title') return row.title || '';
  const value = getRowValue(row, prop);
  if (value === null || value === undefined || value === '') return prop.type === 'checkbox' ? 'No' : '';
  switch (prop.type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
    case 'checkbox':
      return value === true ? 'Yes' : 'No';
    case 'date':
    case 'created_time':
    case 'last_edited_time':
      return dateText(value);
    default:
      return valueToText(value, prop, ctx);
  }
}

export function unparseCsv(header: string[], rows: string[][]): string {
  return Papa.unparse({ fields: header, data: rows }, { escapeFormulae: FORMULA });
}

/** Rows → CSV of values (see the file comment), columns in `propertyIds` order. */
export function rowsToDataCsv(rows: RowRecord[], schema: Record<string, PropertyDef>, propertyIds: string[], ctx: Pick<QueryContext, 'userName' | 'pageTitle' | 'timezone'>): string {
  const props = propertyIds.map((id) => schema[id]).filter((p): p is PropertyDef => !!p && p.type !== 'button');
  return unparseCsv(
    props.map((p) => p.name),
    rows.map((row) => props.map((p) => cellText(row, p, ctx)))
  );
}
