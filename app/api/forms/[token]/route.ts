import { NextResponse } from 'next/server';
import { handle, HttpError, loadAdmin } from '@/lib/workspace/server/context';
import { checkRateLimit, clientIp, loadPublicForm, publicFormDefinition, readCappedJson, submitPublicForm } from '@/lib/workspace/server/forms';
import { HONEYPOT_FIELD } from '@/lib/workspace/shared/views/form';

type Params = { params: Promise<{ token: string }> };

const NO_INDEX = { 'X-Robots-Tag': 'noindex, nofollow' };

/**
 * GET /api/forms/{token}: a published form's questions. No sign-in. Returns only what the
 * form page renders (titles, questions, options) — no ACLs, workspace or member data.
 */
export async function GET(_request: Request, { params }: Params) {
  return handle('forms.public.get', async () => {
    const { token } = await params;
    const admin = await loadAdmin();
    const loaded = await loadPublicForm(admin.adminDb, token);
    return NextResponse.json({ form: publicFormDefinition(loaded) }, { headers: { 'Cache-Control': 'no-store', ...NO_INDEX } });
  });
}

/**
 * POST /api/forms/{token}: submit a published form → creates a row. Body:
 * `{ answers: { [propertyId]: value }, website_url?: '' }`. Abuse protection: a 64 KB body
 * cap, a honeypot field, and a per-IP rate limit (per server instance).
 */
export async function POST(request: Request, { params }: Params) {
  return handle('forms.public.submit', async () => {
    const { token } = await params;
    if (!checkRateLimit(`form:${clientIp(request)}`)) {
      throw new HttpError(429, 'Too many submissions from your network. Please wait a few minutes and try again.', 'rate_limited');
    }
    const body = await readCappedJson(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Invalid submission.', 'bad_request');
    const { answers, [HONEYPOT_FIELD]: honeypot } = body as Record<string, unknown>;
    const admin = await loadAdmin();
    const loaded = await loadPublicForm(admin.adminDb, token);
    if (typeof honeypot === 'string' && honeypot.trim() !== '') {
      // Looks like a bot: answer as if it worked, but store nothing.
      return NextResponse.json({ ok: true, message: publicFormDefinition(loaded).submitMessage }, { status: 201, headers: NO_INDEX });
    }
    const result = await submitPublicForm(admin, loaded, answers);
    if (!result.ok) return NextResponse.json({ error: result.message, code: 'invalid', errors: result.errors }, { status: 400, headers: NO_INDEX });
    return NextResponse.json({ ok: true, message: result.message }, { status: 201, headers: NO_INDEX });
  });
}
