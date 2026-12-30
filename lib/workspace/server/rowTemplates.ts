import 'server-only';
import { createFirestoreAutomationStore } from '@/lib/workspace/core/automations/firestoreStore';
import { coreEnvFromProcess } from '@/lib/workspace/core/records';
import { COLLECTIONS } from '@/lib/workspace/shared/config';
import type { TemplateAction } from '@/lib/workspace/shared/databaseSchemas';
import { sanitizeProperties } from '@/lib/workspace/shared/propertyValues';
import { safeTimeZone } from '@/lib/workspace/shared/query/dates';
import type { Database, Page, Recurrence } from '@/lib/workspace/shared/types';
import { nextRecurrence } from '@/lib/workspace/shared/workItems';
import { HttpError, nowIso, type WsContext } from './context';
import { assertCanEdit, loadPage } from './pages';

async function loadDatabaseAndContainer(ctx: WsContext, databaseId: string): Promise<{ database: Database; container: Page }> {
  const snap = await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).get();
  const database = snap.exists ? ({ ...(snap.data() as Database), id: snap.id } as Database) : null;
  if (!database || database.workspaceId !== ctx.workspaceId) throw new HttpError(404, 'Database not found.', 'not_found');
  const container = await loadPage(ctx, database.containerPageId);
  if (container.deletedAt) throw new HttpError(404, 'Database not found.', 'not_found');
  return { database, container };
}

async function loadTemplate(ctx: WsContext, databaseId: string, templateId: string): Promise<Page> {
  const template = await loadPage(ctx, templateId);
  if (!template.isTemplate || template.databaseId !== databaseId || template.deletedAt) throw new HttpError(404, 'Template not found.', 'not_found');
  return template;
}

export async function templateAction(ctx: WsContext, databaseId: string, input: TemplateAction): Promise<{ ok: true; page?: Page }> {
  const { database, container } = await loadDatabaseAndContainer(ctx, databaseId);
  assertCanEdit(ctx, container);
  if (container.archivedAt) throw new HttpError(409, 'This database is archived.', 'archived');

  switch (input.action) {
    case 'instantiate': {
      const template = await loadTemplate(ctx, databaseId, input.templateId);
      const store = createFirestoreAutomationStore(coreEnvFromProcess(ctx.db), { bucket: ctx.admin.adminStorage.bucket() });
      const page = await store.createRow(
        {
          database,
          container,
          title: input.title ?? template.title,
          // Values from the view's filter win over the template's (checked against the schema).
          properties: sanitizeProperties(database.properties, input.properties ?? {}),
          templateId: template.id,
          source: { kind: 'template', id: template.id },
        },
        { actor: ctx.uid, depth: 0, now: nowIso() }
      );
      return { ok: true, page };
    }
    case 'set_default': {
      if (input.templateId) await loadTemplate(ctx, databaseId, input.templateId);
      await ctx.db.collection(COLLECTIONS.databases).doc(databaseId).update({ defaultTemplateId: input.templateId, updatedAt: nowIso(), updatedBy: ctx.uid });
      return { ok: true };
    }
    case 'set_recurrence': {
      const template = await loadTemplate(ctx, databaseId, input.templateId);
      const ref = ctx.db.collection(COLLECTIONS.pages).doc(template.id);
      if (!input.recurrence) {
        await ref.update({ recurrence: null, updatedAt: nowIso(), updatedBy: ctx.uid });
        return { ok: true };
      }
      const r = input.recurrence;
      if (r.frequency === 'weekly' && r.weekdays && !r.weekdays.length) throw new HttpError(400, 'Choose at least one weekday.', 'bad_request');
      const rule: Recurrence = {
        frequency: r.frequency,
        interval: r.interval ?? 1,
        ...(r.frequency === 'weekly' && r.weekdays?.length ? { weekdays: [...new Set(r.weekdays)].sort() } : {}),
        ...(r.frequency === 'monthly' ? { dayOfMonth: r.dayOfMonth ?? new Date().getUTCDate() } : {}),
        time: r.time ?? '09:00',
        timezone: safeTimeZone(r.timezone),
        enabled: r.enabled ?? true,
        lastRunAt: template.recurrence?.lastRunAt ?? null,
        nextRunAt: null,
      };
      rule.nextRunAt = nextRecurrence(rule, Date.now());
      await ref.update({ recurrence: rule, updatedAt: nowIso(), updatedBy: ctx.uid });
      return { ok: true, page: { ...template, recurrence: rule } };
    }
  }
}
