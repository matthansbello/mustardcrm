import { getWsContext, handle, HttpError } from '@/lib/workspace/server/context';
import { runImport } from '@/lib/workspace/server/import/persist';
import { planImport, type ImportPlan } from '@/lib/workspace/server/import/plan';
import { DEFAULT_ZIP_LIMITS, ImportError, readZip, safeEntryPath } from '@/lib/workspace/server/import/zip';
import type { ImportEvent } from '@/lib/workspace/shared/importExport';
import { parentRefSchema } from '@/lib/workspace/shared/schemas';

export const runtime = 'nodejs';
// Large Notion exports take a while (pages are created one by one to keep ACLs right).
export const maxDuration = 300;

const MAX_SINGLE_FILE = 10 * 1024 * 1024;

/**
 * POST /api/ws/import (multipart: `file`, `parent` as JSON): import a Markdown file, a CSV
 * (→ database), a ZIP of Markdown (folders → nested pages) or a Notion export ZIP.
 * Validation errors return JSON with a 4xx status; once the import starts the response
 * streams NDJSON events: progress…, then done (summary) or error.
 */
export async function POST(request: Request) {
  return handle('import', async () => {
    const ctx = await getWsContext(request);
    if (ctx.member?.role === 'guest') throw new HttpError(403, 'Guests can’t import pages.', 'forbidden');
    const declared = Number(request.headers.get('content-length') || 0);
    if (declared > DEFAULT_ZIP_LIMITS.maxArchiveBytes + 1024 * 1024) throw new HttpError(413, 'Uploads can be up to 50 MB.', 'too_large');

    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new HttpError(400, 'Send the file as multipart form data.', 'bad_request');
    }
    const file = form.get('file');
    if (!(file instanceof File)) throw new HttpError(400, 'Choose a file to import.', 'bad_request');
    let parent;
    try {
      parent = parentRefSchema.parse(JSON.parse(String(form.get('parent') || '{"type":"private"}')));
    } catch {
      throw new HttpError(400, 'Invalid import location.', 'bad_request');
    }

    let plan: ImportPlan;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const name = file.name || 'Import';
      if (/\.zip$/i.test(name) || file.type === 'application/zip') {
        const { files, skipped } = readZip(bytes);
        plan = planImport(files, name, skipped);
      } else if (/\.(md|markdown|csv)$/i.test(name)) {
        if (bytes.byteLength > MAX_SINGLE_FILE) throw new ImportError('Markdown and CSV files can be up to 10 MB.', 'too_large', 413);
        const path = safeEntryPath(name.split(/[\\/]/).pop() || name) || 'Import.md';
        plan = planImport([{ path, bytes }], name);
      } else {
        throw new ImportError('Import .md, .csv or .zip files (Markdown, CSV or a Notion export).', 'unsupported_type', 415);
      }
    } catch (err) {
      if (err instanceof ImportError) throw new HttpError(err.status, err.message, err.code);
      throw err;
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (e: ImportEvent) => controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`));
        let last = 0;
        try {
          const summary = await runImport(ctx, plan, parent, (p) => {
            // At most ~10 progress lines a second.
            const now = Date.now();
            if (now - last < 100 && p.done < p.total) return;
            last = now;
            send({ type: 'progress', ...p });
          });
          send({ type: 'done', summary });
        } catch (err) {
          const status = err instanceof HttpError ? err : null;
          send({ type: 'error', error: status ? status.message : 'The import failed. Please try again.', code: status?.code });
        } finally {
          controller.close();
        }
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  });
}
