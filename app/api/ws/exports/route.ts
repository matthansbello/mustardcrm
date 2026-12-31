import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { listExports, runWorkspaceExport } from '@/lib/workspace/server/workspaceExport';

export const runtime = 'nodejs';
export const maxDuration = 300;

/** GET /api/ws/exports: recent workspace export ZIPs (admins). */
export async function GET(request: Request) {
  return handle('exports.list', async () => {
    const ctx = await getWsContext(request);
    return NextResponse.json({ exports: await listExports(ctx) });
  });
}

/** POST /api/ws/exports: build a workspace export ZIP now (admins) → { export }. */
export async function POST(request: Request) {
  return handle('exports.run', async () => {
    const ctx = await getWsContext(request);
    return NextResponse.json({ export: await runWorkspaceExport(ctx) }, { status: 201 });
  });
}
