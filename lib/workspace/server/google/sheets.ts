/**
 * Google Sheets API v4 over fetch. Framework-free.
 */
import { googleJson } from './http';

const BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export interface SheetTab {
  sheetId: number;
  title: string;
  index: number;
  rowCount?: number;
  columnCount?: number;
}

export interface SpreadsheetInfo {
  spreadsheetId: string;
  title: string;
  url: string;
  tabs: SheetTab[];
}

interface RawSpreadsheet {
  spreadsheetId: string;
  spreadsheetUrl?: string;
  properties?: { title?: string };
  sheets?: { properties?: { sheetId?: number; title?: string; index?: number; gridProperties?: { rowCount?: number; columnCount?: number } } }[];
}

function toInfo(raw: RawSpreadsheet): SpreadsheetInfo {
  return {
    spreadsheetId: raw.spreadsheetId,
    title: raw.properties?.title || 'Untitled spreadsheet',
    url: raw.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${raw.spreadsheetId}/edit`,
    tabs: (raw.sheets || []).map((s) => ({
      sheetId: s.properties?.sheetId ?? 0,
      title: s.properties?.title || 'Sheet1',
      index: s.properties?.index ?? 0,
      rowCount: s.properties?.gridProperties?.rowCount,
      columnCount: s.properties?.gridProperties?.columnCount,
    })),
  };
}

export async function getSpreadsheet(token: string, spreadsheetId: string): Promise<SpreadsheetInfo> {
  const raw = await googleJson<RawSpreadsheet>(`${BASE}/${encodeURIComponent(spreadsheetId)}`, {
    token,
    query: { fields: 'spreadsheetId,spreadsheetUrl,properties.title,sheets.properties(sheetId,title,index,gridProperties(rowCount,columnCount))' },
  });
  return toInfo(raw);
}

/** A1 range for a whole tab ('My tab'!A1:ZZ). Quotes are doubled per the A1 rules. */
export const tabRange = (title: string, cells = '') => `'${title.replace(/'/g, "''")}'${cells ? `!${cells}` : ''}`;

/** Formatted cell strings of a tab (rows × columns), at most `maxRows` rows. */
export async function getTabValues(token: string, spreadsheetId: string, tabTitle: string, maxRows = 10_001): Promise<string[][]> {
  const res = await googleJson<{ values?: unknown[][] }>(`${BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(tabRange(tabTitle, `A1:ZZ${maxRows}`))}`, {
    token,
    query: { valueRenderOption: 'FORMATTED_VALUE', majorDimension: 'ROWS' },
    timeoutMs: 60_000,
  });
  return (res.values || []).map((row) => row.map((v) => (v === null || v === undefined ? '' : String(v))));
}

export async function createSpreadsheet(token: string, title: string, tabTitle: string): Promise<SpreadsheetInfo> {
  const raw = await googleJson<RawSpreadsheet>(BASE, { method: 'POST', token, json: { properties: { title }, sheets: [{ properties: { title: tabTitle } }] } });
  return toInfo(raw);
}

/** Add the tab if the spreadsheet doesn't have it. */
export async function ensureTab(token: string, spreadsheetId: string, tabTitle: string): Promise<void> {
  const info = await getSpreadsheet(token, spreadsheetId);
  if (info.tabs.some((t) => t.title === tabTitle)) return;
  await googleJson<unknown>(`${BASE}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    token,
    json: { requests: [{ addSheet: { properties: { title: tabTitle } } }] },
  });
}

/** Replace a tab's contents with `values` (clears first so removed rows disappear). */
export async function replaceTabValues(token: string, spreadsheetId: string, tabTitle: string, values: (string | number | boolean)[][]): Promise<void> {
  const id = encodeURIComponent(spreadsheetId);
  await googleJson<unknown>(`${BASE}/${id}/values/${encodeURIComponent(tabRange(tabTitle))}:clear`, { method: 'POST', token, json: {} });
  if (!values.length) return;
  await googleJson<unknown>(`${BASE}/${id}/values/${encodeURIComponent(tabRange(tabTitle, 'A1'))}`, {
    method: 'PUT',
    token,
    // RAW: values are written as-is (no formula injection from cell text starting with "=").
    query: { valueInputOption: 'RAW' },
    json: { range: tabRange(tabTitle, 'A1'), majorDimension: 'ROWS', values },
    timeoutMs: 60_000,
  });
}
