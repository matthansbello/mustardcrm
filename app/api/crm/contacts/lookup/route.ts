import { NextResponse } from 'next/server';
import { CrmHttpError, canSeeContact, getCrmContext, handleCrm } from '@/lib/security/crmContext';

/**
 * Which of these email addresses are already contacts? Contacts are per-person (ADR-021),
 * so a browser can't check this itself without missing everyone else's contacts. The
 * answer only names a contact (its id) when the caller may see it; for anyone else's it
 * says "exists" and nothing more, so duplicates are still caught without leaking details.
 */
const MAX_EMAILS = 5000;

export async function POST(request: Request) {
  return handleCrm('contacts.lookup', async () => {
    const ctx = await getCrmContext(request);
    const body = (await request.json().catch(() => null)) as { emails?: unknown } | null;
    if (!body || !Array.isArray(body.emails)) throw new CrmHttpError(400, 'Send { emails: string[] }.', 'bad_request');
    const emails = [
      ...new Set(
        body.emails
          .filter((e): e is string => typeof e === 'string')
          .map((e) => e.toLowerCase().trim())
          .filter((e) => e.includes('@') && e.length <= 320)
      ),
    ];
    if (emails.length > MAX_EMAILS) throw new CrmHttpError(413, `Check at most ${MAX_EMAILS} addresses at a time.`, 'too_many');

    const contacts = ctx.admin.adminDb.collection('organizations').doc(ctx.orgId).collection('contacts');
    const found = new Map<string, string | null>();
    for (let i = 0; i < emails.length; i += 30) {
      const snap = await contacts.where('email', 'in', emails.slice(i, i + 30)).select('email', 'visibleTo').get();
      for (const d of snap.docs) {
        const email = String(d.get('email') || '').toLowerCase();
        const visible = canSeeContact(ctx, { visibleTo: d.get('visibleTo') });
        // Prefer a visible match when several contacts share an address.
        if (!found.has(email) || (visible && found.get(email) === null)) found.set(email, visible ? d.id : null);
      }
    }
    return NextResponse.json({
      existing: [...found].map(([email, contactId]) => ({ email, contactId })),
    });
  });
}
