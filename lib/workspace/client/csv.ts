'use client';

import Papa from 'papaparse';
import { makeProperty, nextColor, propertyOptions } from '@/lib/workspace/shared/properties';
import { shortId } from '@/lib/workspace/shared/ids';
import { getRowValue, valueToText, type QueryContext } from '@/lib/workspace/shared/query';
import type { Database, PropertyDef, RowRecord, SelectOption } from '@/lib/workspace/shared/types';
import { wsApi } from './api';
import { updateDatabase } from './hooks';

/** CSV of the given rows and columns (the current view), using display text. */
export function rowsToCsv(rows: RowRecord[], columns: PropertyDef[], ctx: QueryContext): string {
  const data = rows.map((row) => columns.map((p) => (p.type === 'title' ? row.title : valueToText(getRowValue(row, p), p, ctx))));
  // escapeFormulae: cells starting with = + - @ (tab/CR) get a leading ' so spreadsheet apps
  // don't run them as formulas when someone opens the export (CSV injection).
  return Papa.unparse({ fields: columns.map((c) => c.name), data }, { escapeFormulae: true });
}

export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.replace(/[^\w.\- ]+/g, '_') || 'database.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Import a CSV into a database:
 *  - the "Name"/"Title" column (or the first column) becomes the row title;
 *  - other headers match existing properties by name; unknown headers become Text properties;
 *  - select/multi-select/status values that aren't options yet are added as options first.
 * Rows are created through the server in batches of 500.
 */
export async function importCsv(database: Database, file: File, onProgress?: (done: number, total: number) => void): Promise<number> {
  const text = await file.text();
  const parsed = Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: 'greedy' });
  if (parsed.errors.length && !parsed.data.length) throw new Error(parsed.errors[0].message);
  const headers = (parsed.meta.fields || []).filter((h) => h.trim());
  if (!headers.length) throw new Error('The CSV has no header row.');

  const byName = new Map(Object.values(database.properties).map((p) => [p.name.trim().toLowerCase(), p] as const));
  const titleHeader = headers.find((h) => ['name', 'title', database.properties[database.titlePropertyId]?.name.toLowerCase()].includes(h.trim().toLowerCase())) || headers[0];

  const properties = { ...database.properties };
  const order = [...database.propertyOrder];
  const mapping = new Map<string, string>(); // header → property id
  for (const h of headers) {
    if (h === titleHeader) continue;
    let prop = byName.get(h.trim().toLowerCase());
    if (!prop || prop.type === 'title') {
      prop = makeProperty('text', h.trim().slice(0, 100));
      properties[prop.id] = prop;
      order.push(prop.id);
    }
    mapping.set(h, prop.id);
  }

  // Add missing options for choice properties.
  for (const [h, id] of mapping) {
    const prop = properties[id];
    if (prop.type !== 'select' && prop.type !== 'multi_select' && prop.type !== 'status') continue;
    const existing = propertyOptions(prop);
    const known = new Set(existing.map((o) => o.name.toLowerCase()));
    const added: SelectOption[] = [];
    for (const row of parsed.data) {
      const raw = row[h] || '';
      const values = prop.type === 'multi_select' ? raw.split(',') : [raw];
      for (const v of values.map((x) => x.trim()).filter(Boolean)) {
        if (known.has(v.toLowerCase())) continue;
        known.add(v.toLowerCase());
        added.push({ id: shortId(), name: v.slice(0, 100), color: nextColor([...existing, ...added]) });
      }
    }
    if (!added.length) continue;
    properties[id] =
      prop.type === 'status' ? { ...prop, groups: { ...prop.groups, todo: [...prop.groups.todo, ...added] } } : { ...prop, options: [...prop.options, ...added] };
  }

  if (JSON.stringify(properties) !== JSON.stringify(database.properties)) {
    await updateDatabase(database.id, { properties, propertyOrder: order });
  }

  const rows = parsed.data.map((r) => ({
    title: (r[titleHeader] || '').trim(),
    properties: Object.fromEntries([...mapping].map(([h, id]) => [id, r[h] ?? null])),
  }));

  let done = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500);
    await wsApi.createRows(database.id, { rows: chunk });
    done += chunk.length;
    onProgress?.(done, rows.length);
  }
  return done;
}
