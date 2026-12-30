import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { pickerConfig } from '@/lib/workspace/server/google/env';
import { FEATURE_SCOPES } from '@/lib/workspace/server/google/scopes';
import { assertNotGuest, token } from '@/lib/workspace/server/google/workspaceOps';

const featureSchema = z.enum(['drive', 'sheets']).default('drive');

/**
 * GET /api/ws/integrations/google/picker?feature=drive|sheets — what Google Picker needs in
 * the browser: the browser API key (NEXT_PUBLIC_GOOGLE_PICKER_API_KEY), app id (project
 * number) and a short-lived access token down-scoped to drive.file (never the refresh token,
 * and not the member's other scopes such as Gmail).
 */
export async function GET(request: Request) {
  return handle('google.picker', async () => {
    const ctx = await getWsContext(request);
    assertNotGuest(ctx);
    const feature = featureSchema.parse(new URL(request.url).searchParams.get('feature') || undefined);
    const config = pickerConfig();
    if (!config) throw new HttpError(503, 'Google Picker isn’t configured (NEXT_PUBLIC_GOOGLE_PICKER_API_KEY).', 'google_not_configured');
    const accessToken = await token(ctx, feature, [...FEATURE_SCOPES.drive]);
    return NextResponse.json({ ...config, accessToken }, { headers: { 'Cache-Control': 'no-store' } });
  });
}
