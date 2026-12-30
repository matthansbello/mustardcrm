import 'server-only';
import type { IntegrationPorts } from '@/lib/workspace/core/ports';
import type { CoreEnv } from '@/lib/workspace/core/records';
import { googleCalendarPort, googleChatPort } from '@/lib/workspace/server/google/ports';
import { aiPort } from './ai';
import { createEmailPort } from './email';
import { webhookPort } from './webhook';

/** Integration ports for automations run by the Next.js server (buttons, webhooks, retries). */
export function serverIntegrationPorts(env: CoreEnv, workspaceId: string): IntegrationPorts {
  return {
    chat: googleChatPort,
    calendar: googleCalendarPort,
    email: createEmailPort(env, workspaceId),
    webhook: webhookPort,
    ai: aiPort,
  };
}
