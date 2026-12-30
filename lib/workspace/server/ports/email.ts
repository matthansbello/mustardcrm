/**
 * Email port for automations: queues mail in ws_mail for the "Trigger Email from Firestore"
 * extension, like Phase 2 notification emails. A no-op unless WS_EMAIL_ENABLED=true.
 *
 * No `server-only` import: the Cloud Functions bundle uses this file too.
 */
import type { EmailPort } from '../../core/ports';
import type { CoreEnv } from '../../core/records';
import { COLLECTIONS } from '../../shared/config';

const MAX_RECIPIENTS = 20;
const MAX_BODY = 50_000;

export function createEmailPort(env: CoreEnv, workspaceId: string): EmailPort {
  return {
    async sendEmail(input) {
      if (!env.emailEnabled) return;
      const to = [...new Set(input.to.map((s) => s.trim()).filter(Boolean))].slice(0, MAX_RECIPIENTS);
      if (!to.length) return;
      await env.db.collection(COLLECTIONS.mail).add({
        to,
        workspaceId,
        message: {
          subject: input.subject.replace(/[\r\n]+/g, ' ').slice(0, 200),
          text: input.text.slice(0, MAX_BODY),
          ...(input.html ? { html: input.html.slice(0, MAX_BODY) } : {}),
        },
        source: 'automation',
        createdAt: new Date().toISOString(),
      });
    },
  };
}
