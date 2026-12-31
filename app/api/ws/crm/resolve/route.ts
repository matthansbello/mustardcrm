import { NextResponse } from 'next/server';
import { getWsContext, handle, HttpError, readJson } from '@/lib/workspace/server/context';
import { crmViewer, resolveCrm } from '@/lib/workspace/server/crm';
import { isCrmCollection, isCrmRecordId, MAX_RESOLVE_IDS, type CrmCollection } from '@/lib/workspace/shared/crmLink';

/**
 * POST /api/ws/crm/resolve { collection, ids }: display fields for linked CRM records, as
 * the caller is allowed to see them. Ids the caller can't see come back as
 * `{ status: 'restricted' }` ("Restricted record"); guests get only placeholders.
 */
export async function POST(request: Request) {
  return handle('crm.resolve', async () => {
    const ctx = await getWsContext(request);
    const body = await readJson(request, (data): { collection: CrmCollection; ids: string[] } => {
      const { collection, ids } = (data || {}) as { collection?: unknown; ids?: unknown };
      if (!isCrmCollection(collection)) throw new Error('Unknown CRM collection.');
      if (!Array.isArray(ids) || ids.length > MAX_RESOLVE_IDS) throw new Error(`Send up to ${MAX_RESOLVE_IDS} ids.`);
      return { collection, ids: ids.filter(isCrmRecordId) };
    });
    if (!body.ids.length) return NextResponse.json({ records: [] });
    const viewer = await crmViewer(ctx);
    const records = await resolveCrm(ctx, viewer, body.collection, body.ids);
    return NextResponse.json({ records }, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}
