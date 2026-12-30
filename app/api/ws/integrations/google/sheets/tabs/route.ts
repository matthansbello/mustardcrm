import { NextResponse } from 'next/server';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { getSpreadsheet } from '@/lib/workspace/server/google/sheets';
import { spreadsheetIdFrom } from '@/lib/workspace/server/google/sheetsMapping';
import { google, token } from '@/lib/workspace/server/google/workspaceOps';

/** GET ?spreadsheet=<id or URL> — the spreadsheet's title and tabs. */
export async function GET(request: Request) {
  return handle('google.sheets.tabs', async () => {
    const ctx = await getWsContext(request);
    const spreadsheetId = spreadsheetIdFrom(new URL(request.url).searchParams.get('spreadsheet') || '');
    if (!spreadsheetId) throw new HttpError(400, 'Paste a Google Sheets link or pick a spreadsheet.', 'bad_request');
    const tok = await token(ctx, 'sheets');
    const info = await google(() => getSpreadsheet(tok, spreadsheetId));
    return NextResponse.json({ spreadsheet: info });
  });
}
