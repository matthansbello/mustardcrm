import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { listTemplates, saveAsTemplate } from '@/lib/workspace/server/workspaceTemplates';

const saveSchema = z.object({ pageId: z.string().min(1).max(64), description: z.string().max(300).default('') });

/** GET /api/ws/workspace-templates: templates saved from pages ("Workspace templates" in the gallery). */
export async function GET(request: Request) {
  return handle('workspaceTemplates.list', async () => {
    const ctx = await getWsContext(request);
    return NextResponse.json({ templates: await listTemplates(ctx) });
  });
}

/** POST /api/ws/workspace-templates { pageId, description }: save a page (and its sub-pages) as a template. */
export async function POST(request: Request) {
  return handle('workspaceTemplates.save', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => saveSchema.parse(d));
    const template = await saveAsTemplate(ctx, input.pageId, input.description);
    return NextResponse.json({ template: { id: template.id, title: template.title } }, { status: 201 });
  });
}
