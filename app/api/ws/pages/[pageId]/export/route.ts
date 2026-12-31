import { contentDisposition, exportPage } from '@/lib/workspace/server/exports';
import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';

type Params = { params: Promise<{ pageId: string }> };

/**
 * GET /api/ws/pages/{pageId}/export?format=md|html|pdf: the page as Markdown or as a
 * print-optimised HTML document (`pdf` returns the same HTML; the browser prints it to PDF).
 */
export async function GET(request: Request, { params }: Params) {
  return handle('pages.export', async () => {
    const { pageId } = await params;
    const format = new URL(request.url).searchParams.get('format') || 'md';
    if (format !== 'md' && format !== 'html' && format !== 'pdf') throw new HttpError(400, 'Unknown export format.', 'bad_request');
    const ctx = await getWsContext(request);
    const file = await exportPage(ctx, pageId, format);
    return new Response(file.body, {
      headers: {
        'Content-Type': file.contentType,
        'Content-Disposition': contentDisposition(file.filename),
        'Cache-Control': 'no-store',
        // Never run anything if the HTML is opened from this origin.
        ...(format === 'md' ? {} : { 'Content-Security-Policy': "sandbox allow-modals; default-src 'none'; img-src https: data:; style-src 'unsafe-inline'" }),
      },
    });
  });
}
