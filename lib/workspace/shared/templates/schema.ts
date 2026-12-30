/**
 * Request schema for POST /api/ws/templates (install a template).
 */
import { z } from 'zod';
import { parentRefSchema } from '../schemas';

export const installTemplateSchema = z.object({
  templateId: z.string().min(1).max(64).regex(/^[a-z0-9-]+$/, 'Invalid template id'),
  /** Where the template's root page goes. Rows can't hold templates, so databases are refused. */
  parent: parentRefSchema.refine((p) => p.type !== 'database', 'Templates can’t be installed inside a database.'),
});

export type InstallTemplateInput = z.infer<typeof installTemplateSchema>;
