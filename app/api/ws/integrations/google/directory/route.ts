import { NextResponse } from 'next/server';
import { getWsContext, handle } from '@/lib/workspace/server/context';
import { searchDirectory } from '@/lib/workspace/server/google/directory';
import { getAccessToken, GoogleNotConnectedError } from '@/lib/workspace/server/google/tokens';
import { google } from '@/lib/workspace/server/google/workspaceOps';

/**
 * GET ?q= — people from the Google Workspace directory, for invite autocomplete.
 * Not connected → { connected: false, people: [] } so the invite UI can fall back quietly.
 */
export async function GET(request: Request) {
  return handle('google.directory', async () => {
    const ctx = await getWsContext(request);
    const q = (new URL(request.url).searchParams.get('q') || '').slice(0, 100);
    let tok: string;
    try {
      tok = await getAccessToken(ctx.db, ctx.uid, 'directory');
    } catch (err) {
      if (err instanceof GoogleNotConnectedError) return NextResponse.json({ connected: false, people: [] });
      throw err;
    }
    const people = await google(() => searchDirectory(tok, q));
    return NextResponse.json({ connected: true, people });
  });
}
