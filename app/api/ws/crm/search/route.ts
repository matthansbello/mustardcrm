import { NextResponse } from 'next/server';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { crmViewer, searchCrm } from '@/lib/workspace/server/crm';
import { isCrmViewer } from '@/lib/workspace/core/crm/access';
import { isCrmCollection } from '@/lib/workspace/shared/crmLink';

/**
 * GET /api/ws/crm/search?collection=contacts&q=…: CRM records for the crm_link picker.
 * Only CRM team members get results, and contacts are limited to those the caller can see
 * in the CRM (ADR-021). Only whitelisted fields are returned. Never cached.
 */
export async function GET(request: Request) {
  return handle('crm.search', async () => {
    const ctx = await getWsContext(request);
    const url = new URL(request.url);
    const collection = url.searchParams.get('collection');
    if (!isCrmCollection(collection)) throw new HttpError(400, 'Unknown CRM collection.', 'bad_request');
    const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
    const viewer = await crmViewer(ctx);
    if (!isCrmViewer(viewer)) throw new HttpError(403, 'CRM records are only available to members of the CRM team.', 'not_crm_member');
    const result = await searchCrm(ctx, viewer, collection, q);
    return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
  });
}
