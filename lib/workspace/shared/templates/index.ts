/**
 * Installable project templates (notionprd.md §8.1). Pure module: safe in the browser
 * (gallery preview) and on the server (installer).
 */
import type { TemplateSummary } from '../types';
import { cohortTracker } from './defs/cohortTracker';
import { contentCalendar } from './defs/contentCalendar';
import { docsWiki } from './defs/docsWiki';
import { meetingNotes } from './defs/meetingNotes';
import { okrs } from './defs/okrs';
import { projectsTasks } from './defs/projectsTasks';
import { sprints } from './defs/sprints';
import type { TemplateDefinition } from './types';

export type * from './types';
export { validateTemplate, MAX_TEMPLATE_DOCS } from './validate';
export { templatePreview, type TemplatePreview } from './preview';

/** Gallery order. */
export const TEMPLATES: readonly TemplateDefinition[] = [projectsTasks, sprints, meetingNotes, docsWiki, contentCalendar, cohortTracker, okrs];

export const TEMPLATE_SUMMARIES: readonly TemplateSummary[] = TEMPLATES.map(({ id, name, description, icon, category }) => ({ id, name, description, icon, category }));

export const TEMPLATE_CATEGORY_LABEL: Record<TemplateSummary['category'], string> = {
  projects: 'Projects',
  meetings: 'Meetings',
  docs: 'Docs & wikis',
  content: 'Content',
  education: 'School',
  planning: 'Planning',
};

export function getTemplate(id: string): TemplateDefinition | undefined {
  return TEMPLATES.find((t) => t.id === id);
}
