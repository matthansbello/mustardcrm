import { NextResponse } from 'next/server';
import { z } from 'zod';
import { parentRefSchema } from '@/lib/workspace/shared/schemas';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';
import { spreadsheetIdFrom } from '@/lib/workspace/server/google/sheetsMapping';
import { importSheet, previewSheet } from '@/lib/workspace/server/google/workspaceOps';

const TYPES = ['title', 'text', 'number', 'checkbox', 'date', 'select', 'multi_select', 'url', 'email', 'phone'] as const;

const schema = z.object({
  spreadsheet: z.string().min(1).max(500),
  tab: z.string().min(1).max(200),
  parent: parentRefSchema.default({ type: 'private' }),
  title: z.string().max(200).optional(),
  /** true: only detect column types and return a preview. */
  dryRun: z.boolean().default(false),
  columns: z.array(z.object({ index: z.number().int().min(0).max(1000), type: z.enum(TYPES) })).max(1000).optional(),
});

/** POST — import a Sheet tab as a database (with column type detection), or preview it. */
export async function POST(request: Request) {
  return handle('google.sheets.import', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => schema.parse(d));
    const spreadsheetId = spreadsheetIdFrom(input.spreadsheet);
    if (!spreadsheetId) throw new HttpError(400, 'Paste a Google Sheets link or pick a spreadsheet.', 'bad_request');
    if (input.dryRun) {
      const p = await previewSheet(ctx, spreadsheetId, input.tab);
      return NextResponse.json({ preview: { spreadsheetTitle: p.spreadsheetTitle, tab: p.tab, columns: p.columns, rowCount: p.rowCount, sample: p.sample } });
    }
    const result = await importSheet(ctx, { spreadsheetId, tab: input.tab, parent: input.parent, title: input.title, columns: input.columns });
    return NextResponse.json(result, { status: 201 });
  });
}
