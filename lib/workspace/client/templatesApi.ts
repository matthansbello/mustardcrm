'use client';

import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { TemplatePreview } from '@/lib/workspace/shared/templates';
import type { InstallTemplateInput } from '@/lib/workspace/shared/templates/schema';
import type { Page, TemplateSummary } from '@/lib/workspace/shared/types';
import { wsRequest } from './api';

export const templatesApi = {
  list: () => wsRequest<{ templates: TemplateSummary[]; previews: Record<string, TemplatePreview> }>('/api/ws/templates'),
  install: (templateId: string, parent: Exclude<ParentRef, { type: 'database' }>) =>
    wsRequest<{ rootPageId: string; page: Page }>('/api/ws/templates', {
      method: 'POST',
      body: JSON.stringify({ templateId, parent } satisfies InstallTemplateInput),
    }),
};
