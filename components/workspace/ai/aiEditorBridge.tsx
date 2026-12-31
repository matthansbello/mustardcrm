'use client';
/**
 * The small, eagerly loaded half of AI in the editor: entry points (slash item, selection
 * toolbar button) call `openAiMenu`, and the lazily loaded AiEditorHost (one per editor)
 * handles it. Keeps the AI menu, streaming and Markdown preview out of the editor bundle.
 */
import React from 'react';
import { FormattingToolbarExtension } from '@blocknote/core/extensions';
import {
  FormattingToolbar,
  getFormattingToolbarItems,
  useBlockNoteEditor,
  useComponentsContext,
  useEditorState,
  useExtension,
  type DefaultReactSuggestionItem,
} from '@blocknote/react';
import { FileText, Sparkles, Table2 } from 'lucide-react';
import { openAiDialog } from '@/lib/workspace/client/aiDialogs';

/**
 * selection: work on the selected text; cursor: the empty line / cursor position;
 * page: generate a whole page from a prompt (empty pages).
 */
export type AiMenuMode = 'selection' | 'cursor' | 'page';

type Handler = (mode: AiMenuMode) => void;
const handlers = new WeakMap<object, Handler>();
const pending = new WeakMap<object, AiMenuMode>();

/** Open the AI menu for `editor`. Queued if the host is still loading. */
export function openAiMenu(editor: object, mode: AiMenuMode) {
  const h = handlers.get(editor);
  if (h) h(mode);
  else pending.set(editor, mode);
}

/** AiEditorHost registers here; returns the unregister function. */
export function registerAiMenuHandler(editor: object, handler: Handler): () => void {
  handlers.set(editor, handler);
  const queued = pending.get(editor);
  if (queued) {
    pending.delete(editor);
    queueMicrotask(() => handler(queued));
  }
  return () => {
    if (handlers.get(editor) === handler) handlers.delete(editor);
  };
}

/** "Ask AI" in the selection toolbar (shown only while text is selected). */
function AskAiButton() {
  const Components = useComponentsContext()!;
  // The workspace schema's editor type isn't needed here.
  const editor = useBlockNoteEditor<any, any, any>(); // eslint-disable-line @typescript-eslint/no-explicit-any
  const { store } = useExtension(FormattingToolbarExtension);
  const empty = useEditorState({ editor, selector: ({ editor: e }) => e.prosemirrorState.selection.empty });
  if (empty) return null;
  return (
    <Components.FormattingToolbar.Button
      className="bn-toolbar-button ws-ai-toolbar-button"
      label="Ask AI"
      mainTooltip="Ask AI to edit or explain the selection"
      onClick={() => {
        openAiMenu(editor, 'selection');
        store.setState(false);
      }}
    >
      <span className="flex items-center gap-1 text-[13px] font-medium">
        <Sparkles className="h-3.5 w-3.5 text-accent" /> Ask AI
      </span>
    </Components.FormattingToolbar.Button>
  );
}

/** The default selection toolbar with "Ask AI" in front (used when AI is available). */
export function AiFormattingToolbar() {
  return <FormattingToolbar>{[<AskAiButton key="askAi" />, ...getFormattingToolbarItems()]}</FormattingToolbar>;
}

interface DocLike {
  document: { type: string; content?: unknown; children?: unknown[] }[];
}

/** Empty paragraph, or one holding only the slash-menu query being typed ("/ai"). */
const blockIsEmpty = (b: DocLike['document'][number]) => {
  if (b.type !== 'paragraph' || b.children?.length) return false;
  if (!Array.isArray(b.content)) return true;
  const text = b.content.map((c: { type?: string; text?: string }) => (c.type === 'text' ? String(c.text ?? '') : '\u0000')).join('').trim();
  return !text || /^\/\S*$/.test(text);
};

/** "/ai" slash items: Ask AI everywhere, plus "Generate page with AI" while the page is empty. */
export function aiSlashItems(editor: DocLike & object, ctx?: { pageId: string }): DefaultReactSuggestionItem[] {
  const group = 'AI';
  const items: DefaultReactSuggestionItem[] = [
    {
      title: 'Ask AI',
      subtext: 'Write, continue, summarise, brainstorm or draft with AI',
      aliases: ['ai', 'assistant', 'write', 'continue', 'summarize', 'summarise', 'brainstorm', 'draft', 'action items', 'translate'],
      group,
      icon: <Sparkles className="h-[18px] w-[18px]" />,
      onItemClick: () => openAiMenu(editor, 'cursor'),
    },
  ];
  if (editor.document.every(blockIsEmpty)) {
    items.push({
      title: 'Generate page with AI',
      subtext: 'Describe the page and AI drafts it',
      aliases: ['ai', 'generate', 'page', 'draft page'],
      group,
      icon: <FileText className="h-[18px] w-[18px]" />,
      onItemClick: () => openAiMenu(editor, 'page'),
    });
  }
  if (ctx?.pageId) {
    const pageId = ctx.pageId;
    items.push({
      title: 'Database with AI',
      subtext: 'Describe it; AI proposes properties, views and sample rows',
      aliases: ['ai', 'generate', 'database', 'table', 'db'],
      group,
      icon: <Table2 className="h-[18px] w-[18px]" />,
      onItemClick: () =>
        openAiDialog({
          kind: 'database',
          parent: { type: 'page', id: pageId },
          onCreated: (page) => {
            // Link the new page where the slash menu was opened.
            const ed = editor as unknown as LinkInserter;
            try {
              const at = ed.getTextCursorPosition().block;
              ed.insertBlocks([{ type: 'pageLink', props: { pageId: page.id } }], at, 'after');
            } catch {
              // The editor may have unmounted (we navigate to the new page anyway).
            }
          },
        }),
    });
  }
  return items;
}

/** The two editor methods "Database with AI" uses (custom block types aren't in BlockNote's default typing). */
interface LinkInserter {
  getTextCursorPosition(): { block: unknown };
  insertBlocks(blocks: { type: string; props: Record<string, unknown> }[], ref: unknown, placement: 'before' | 'after'): void;
}
