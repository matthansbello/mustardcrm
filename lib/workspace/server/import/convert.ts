/**
 * Convert one planned Markdown file into blocks once page ids exist (pure): links to other
 * imported files become page links / @page mentions, images inside the archive use the URLs
 * they were uploaded to, external https images are kept.
 */
import { markdownToBlocks, SAFE_URL, type MdBlock } from '../../shared/markdown';
import { dirname, linkPath, resolvePath, type ImportPlan } from './plan';

export function resolveArchiveLink(plan: Pick<ImportPlan, 'pathKeys'>, fromPath: string | null, href: string): string | null {
  const p = linkPath(href);
  if (!p) return null;
  const full = resolvePath(fromPath ? dirname(fromPath) : '', p);
  if (full === null) return null;
  return plan.pathKeys.get(full) ?? plan.pathKeys.get(full.replace(/\/+$/, '')) ?? plan.pathKeys.get(`${full}.md`) ?? null;
}

/** Archive paths of images a Markdown file references. */
export function imageRefs(markdown: string, fromPath: string | null): string[] {
  const out = new Set<string>();
  for (const m of markdown.matchAll(/!\[(?:\\.|[^\]\\])*\]\(\s*<?([^)>\s]+)>?/g)) {
    const p = linkPath(m[1]);
    const full = p ? resolvePath(fromPath ? dirname(fromPath) : '', p) : null;
    if (full) out.add(full);
  }
  return [...out];
}

export function jobBlocks(
  plan: Pick<ImportPlan, 'pathKeys'>,
  job: { path: string | null; markdown: string },
  ids: Map<string, string>,
  imageUrl: (archivePath: string) => string | null
): MdBlock[] {
  const dir = job.path ? dirname(job.path) : '';
  return markdownToBlocks(job.markdown, {
    resolveLink: (href) => {
      if (SAFE_URL.test(href)) return { kind: 'url', href };
      const key = resolveArchiveLink(plan, job.path, href);
      const id = key ? ids.get(key) : undefined;
      return id ? { kind: 'page', id } : null;
    },
    resolveImage: (src) => {
      if (/^https:\/\//i.test(src)) return src;
      const p = linkPath(src);
      const full = p ? resolvePath(dir, p) : null;
      return full ? imageUrl(full) : null;
    },
  });
}
