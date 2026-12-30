import { NextResponse } from 'next/server';
import { getWsContext, handle, readJson } from '@/lib/workspace/server/context';
import { installTemplate } from '@/lib/workspace/server/templates';
import { TEMPLATE_SUMMARIES, TEMPLATES, templatePreview } from '@/lib/workspace/shared/templates';
import { installTemplateSchema } from '@/lib/workspace/shared/templates/schema';

/** GET /api/ws/templates: the template gallery (summaries + what each one creates). */
export async function GET(request: Request) {
  return handle('templates.list', async () => {
    await getWsContext(request);
    const previews = Object.fromEntries(TEMPLATES.map((t) => [t.id, templatePreview(t)]));
    return NextResponse.json({ templates: TEMPLATE_SUMMARIES, previews });
  });
}

/** POST /api/ws/templates: install { templateId, parent } → { rootPageId, page }. */
export async function POST(request: Request) {
  return handle('templates.install', async () => {
    const ctx = await getWsContext(request);
    const input = await readJson(request, (d) => installTemplateSchema.parse(d));
    const { rootPageId, page } = await installTemplate(ctx, input.templateId, input.parent);
    return NextResponse.json({ rootPageId, page }, { status: 201 });
  });
}
