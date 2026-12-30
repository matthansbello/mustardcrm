/**
 * What installing a template creates, for the gallery preview and the GET route.
 */
import { PROPERTY_TYPE_LABEL } from '../properties';
import type { ViewType } from '../types';
import type { TemplateDefinition } from './types';
import { walkTemplate } from './walk';

export interface TemplatePreview {
  pages: { key: string; title: string; icon: string | null; depth: number }[];
  databases: {
    key: string;
    title: string;
    icon: string | null;
    inline: boolean;
    depth: number;
    properties: { name: string; type: string }[];
    views: { name: string; type: ViewType }[];
    sampleRows: number;
    rowTemplates: { title: string; recurring: boolean }[];
  }[];
  totals: { pages: number; databases: number; rows: number };
}

export function templatePreview(def: TemplateDefinition): TemplatePreview {
  const preview: TemplatePreview = { pages: [], databases: [], totals: { pages: 0, databases: 0, rows: 0 } };
  for (const { node, depth } of walkTemplate(def)) {
    if (node.kind === 'page') {
      preview.pages.push({ key: node.key, title: node.title, icon: node.icon ?? null, depth });
      continue;
    }
    const rows = node.rows?.length ?? 0;
    preview.databases.push({
      key: node.key,
      title: node.title,
      icon: node.icon ?? null,
      inline: !!node.inline,
      depth,
      properties: [
        { name: node.titleName ?? 'Name', type: PROPERTY_TYPE_LABEL.title },
        ...node.properties.map((p) => ({ name: p.name, type: PROPERTY_TYPE_LABEL[p.type] })),
      ],
      views: node.views.map((v) => ({ name: v.name, type: v.type })),
      sampleRows: rows,
      rowTemplates: (node.rowTemplates ?? []).map((t) => ({ title: t.title, recurring: !!t.recurrence?.enabled })),
    });
    preview.totals.rows += rows;
  }
  preview.totals.pages = preview.pages.length;
  preview.totals.databases = preview.databases.length;
  return preview;
}
