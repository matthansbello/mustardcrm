/**
 * Tree helpers for template definitions: every node in creation order (parents first).
 */
import type { TemplateDefinition, TplBlock, TplDatabase, TplNode, TplPage } from './types';

export interface WalkedNode {
  node: TplNode;
  /** Key of the page that holds this node (null for the root). */
  parentKey: string | null;
  depth: number;
}

/** Root first, then each child before its own children (parents always precede children). */
export function walkTemplate(def: TemplateDefinition): WalkedNode[] {
  const out: WalkedNode[] = [];
  const visit = (node: TplNode, parentKey: string | null, depth: number) => {
    out.push({ node, parentKey, depth });
    if (node.kind === 'page') for (const child of node.children ?? []) visit(child, node.key, depth + 1);
  };
  visit(def.root, null, 0);
  return out;
}

export const templatePages = (def: TemplateDefinition): TplPage[] =>
  walkTemplate(def)
    .map((w) => w.node)
    .filter((n): n is TplPage => n.kind === 'page');

export const templateDatabases = (def: TemplateDefinition): TplDatabase[] =>
  walkTemplate(def)
    .map((w) => w.node)
    .filter((n): n is TplDatabase => n.kind === 'database');

/** Every block, depth-first, including nested children. */
export function flattenBlocks(blocks: TplBlock[] | undefined): TplBlock[] {
  const out: TplBlock[] = [];
  const walk = (list: TplBlock[]) => {
    for (const b of list) {
      out.push(b);
      if ('children' in b && b.children) walk(b.children);
    }
  };
  walk(blocks ?? []);
  return out;
}
