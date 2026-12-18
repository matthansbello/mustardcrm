import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import {
  duplicatePage,
  movePage,
  purgePage,
  restorePage,
  setArchived,
  setPermissions,
  trashPage,
} from '@/lib/workspace/server/pages';
import { pageActionSchema } from '@/lib/workspace/shared/schemas';

type Params = { params: Promise<{ pageId: string }> };

/**
 * POST /api/ws/pages/{pageId} with `{ action, ... }`: every page operation that touches
 * server-only fields (ancestry, ACL, trash state).
 */
export async function POST(request: Request, { params }: Params) {
  return handle('pages.action', async () => {
    const { pageId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => pageActionSchema.parse(d));
    switch (input.action) {
      case 'move':
        return NextResponse.json({ page: await movePage(ctx, pageId, input.parent, input.sortKey) });
      case 'duplicate':
        return NextResponse.json({ page: await duplicatePage(ctx, pageId) }, { status: 201 });
      case 'trash':
        await trashPage(ctx, pageId);
        return NextResponse.json({ ok: true });
      case 'restore':
        return NextResponse.json({ page: await restorePage(ctx, pageId) });
      case 'archive':
      case 'unarchive':
        await setArchived(ctx, pageId, input.action === 'archive');
        return NextResponse.json({ ok: true });
      case 'purge':
        return NextResponse.json({ deleted: await purgePage(ctx, pageId) });
      case 'permissions':
        return NextResponse.json({
          page: await setPermissions(ctx, pageId, input.explicitPermissions, input.inheritPermissions),
        });
    }
  });
}
