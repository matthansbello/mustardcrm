import { NextResponse } from 'next/server';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { getFileMetadata } from '@/lib/workspace/server/google/drive';
import { google, token } from '@/lib/workspace/server/google/workspaceOps';

type Params = { params: Promise<{ fileId: string }> };

/**
 * GET /api/ws/integrations/google/drive/files/{fileId} — metadata for a Drive embed (title,
 * icon, owner, last modified, links), fetched with the caller's own token, so it only works
 * for files the caller can open.
 */
export async function GET(request: Request, { params }: Params) {
  return handle('google.drive.file', async () => {
    const { fileId } = await params;
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) throw new HttpError(400, 'Invalid file id.', 'bad_request');
    const ctx = await getWsContext(request);
    const tok = await token(ctx, 'drive');
    const f = await google(() => getFileMetadata(tok, fileId));
    return NextResponse.json({
      file: {
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        iconLink: f.iconLink || null,
        thumbnailLink: f.thumbnailLink || null,
        webViewLink: f.webViewLink || null,
        modifiedTime: f.modifiedTime || null,
        ownerName: f.owners?.[0]?.displayName || f.owners?.[0]?.emailAddress || null,
      },
    });
  });
}
