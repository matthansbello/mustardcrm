'use client';
/** Client calls for AI generation and smart search (app/api/ws/ai/generate/*, /api/ws/ai/search). */
import type { DatabaseProposal, RowsConversion } from '@/lib/workspace/core/ai/generate';
import type { SmartSearchResult } from '@/lib/workspace/core/ai/smartSearch';
import type { ParentRef } from '@/lib/workspace/shared/schemas';
import type { Page } from '@/lib/workspace/shared/types';
import { aiRequest } from './aiApi';

export type { DatabaseProposal, RowsConversion, SmartSearchResult };

export interface SmartSearchHit extends SmartSearchResult {
  containerPageId: string;
  title: string;
}

export const aiGenerateApi = {
  proposeDatabase: (description: string) => aiRequest<{ proposal: DatabaseProposal }>('/api/ws/ai/generate/database', { description }),
  createDatabase: (proposal: DatabaseProposal, parent: ParentRef) =>
    aiRequest<{ rootPageId: string; page: Page }>('/api/ws/ai/generate/database/create', { proposal, parent }),
  proposeRows: (databaseId: string, text: string) => aiRequest<RowsConversion>('/api/ws/ai/generate/rows', { databaseId, text }),
  formula: (databaseId: string, propertyId: string | null, request: string) =>
    aiRequest<{ expression: string; explanation: string; resultType: string | null; attempts: number }>('/api/ws/ai/generate/formula', { databaseId, propertyId, request }),
  search: (query: string) => aiRequest<{ result: SmartSearchHit | null; message?: string }>('/api/ws/ai/search', { query }),
};
