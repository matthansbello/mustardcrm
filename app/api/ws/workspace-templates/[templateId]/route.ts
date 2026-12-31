import { NextResponse } from 'next/server';
import { z } from 'zod';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { deleteTemplate, useTemplate } from '@/lib/workspace/server/workspaceTemplates';
import { parentRefSchema } from '@/lib/workspace/shared/schemas';

type Params = { params: Promise<{ templateId: string }> };

const useSchema = z.object({ parent: parentRefSchema });

/** POST /api/ws/workspace-templates/{id} { parent }: create pages from the template → { page }. */
export async function POST(request: Request, { params }: Params) {
  return handle('workspaceTemplates.use', async () => {
    const { templateId } = await params;
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => useSchema.parse(d));
    const page = await useTemplate(ctx, templateId, input.parent);
    return NextResponse.json({ page }, { status: 201 });
  });
}

/** DELETE /api/ws/workspace-templates/{id}: delete a workspace template (admins or its saver). */
export async function DELETE(request: Request, { params }: Params) {
  return handle('workspaceTemplates.delete', async () => {
    const { templateId } = await params;
    const ctx = await getWsContext(request);
    return NextResponse.json({ deleted: await deleteTemplate(ctx, templateId) });
  });
}
