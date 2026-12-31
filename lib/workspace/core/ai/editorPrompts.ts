/**
 * Prompts for AI in the editor (notionprd.md §9.2.1) and "Generate a page from a prompt"
 * (§9.2.4). Framework-free so the prompt rules can be unit-tested: every piece of page
 * content (selection, surrounding text, the page, its title) goes through dataBlock(); only
 * the action and the user's own typed prompt are instructions.
 */
import { z } from 'zod';
import type { AiFeature } from '../../shared/types';
import { dataBlock, systemPrompt, TRANSLATE_LANGUAGES } from './prompts';
import type { AiRequest } from './provider';

export const EDITOR_AI_ACTIONS = [
  'continue',
  'improve',
  'fix',
  'shorter',
  'longer',
  'tone',
  'simplify',
  'translate',
  'summarize',
  'action_items',
  'explain',
  'brainstorm',
  'draft',
  'edit',
  'draft_page',
] as const;
export type EditorAiAction = (typeof EDITOR_AI_ACTIONS)[number];

export const EDITOR_AI_TONES = ['professional', 'casual', 'friendly', 'confident', 'straightforward', 'persuasive', 'empathetic'] as const;
export type EditorAiTone = (typeof EDITOR_AI_TONES)[number];

/** Input caps (characters). The client trims to these too; longer bodies are rejected. */
export const EDITOR_AI_LIMITS = { selection: 24_000, context: 8_000, document: 60_000, prompt: 2_000, title: 300 } as const;

export const editorAiInputSchema = z
  .object({
    pageId: z.string().min(1).max(128),
    action: z.enum(EDITOR_AI_ACTIONS),
    /** Selected content as Markdown. */
    selection: z.string().max(EDITOR_AI_LIMITS.selection).optional(),
    /** Text just before the cursor / selection (Markdown), for continuity. */
    context: z.string().max(EDITOR_AI_LIMITS.context).optional(),
    /** The whole page as Markdown (summarise / action items / brainstorm without a selection). */
    document: z.string().max(EDITOR_AI_LIMITS.document).optional(),
    /** What the user typed (draft, brainstorm topic, edit instruction, page prompt). */
    prompt: z.string().max(EDITOR_AI_LIMITS.prompt).optional(),
    pageTitle: z.string().max(EDITOR_AI_LIMITS.title).optional(),
    tone: z.enum(EDITOR_AI_TONES).optional(),
    language: z.enum(TRANSLATE_LANGUAGES).optional(),
  })
  .superRefine((v, ctx) => {
    const has = (s?: string) => !!s && s.trim().length > 0;
    const need = (ok: boolean, message: string) => {
      if (!ok) ctx.addIssue({ code: 'custom', message });
    };
    switch (v.action) {
      case 'continue':
        need(has(v.selection) || has(v.context) || has(v.document), 'Write something first, then ask AI to continue.');
        break;
      case 'improve':
      case 'fix':
      case 'shorter':
      case 'longer':
      case 'simplify':
        need(has(v.selection), 'Select some text first.');
        break;
      case 'tone':
        need(has(v.selection), 'Select some text first.');
        need(!!v.tone, 'Choose a tone.');
        break;
      case 'translate':
        need(has(v.selection) || has(v.document), 'Select some text first.');
        need(!!v.language, 'Choose a language.');
        break;
      case 'summarize':
      case 'action_items':
      case 'explain':
        need(has(v.selection) || has(v.document), 'There is nothing on this page yet.');
        break;
      case 'brainstorm':
        need(has(v.prompt) || has(v.selection) || has(v.document), 'Describe what to brainstorm.');
        break;
      case 'edit':
        need(has(v.selection), 'Select some text first.');
        need(has(v.prompt), 'Describe the change.');
        break;
      case 'draft':
      case 'draft_page':
        need(has(v.prompt), 'Describe what to write.');
        break;
    }
  });
export type EditorAiInput = z.infer<typeof editorAiInputSchema>;

/** Usage is counted as 'generate_page' for whole-page drafts, 'editor' otherwise. */
export function editorAiFeature(action: EditorAiAction): AiFeature {
  return action === 'draft_page' ? 'generate_page' : 'editor';
}

const MARKDOWN_RULES = [
  'Write the result in Markdown (headings, lists, **bold**, tables when useful).',
  'Reply with the result only: no preface such as "Here is…", no closing remarks, and do not wrap it in a code fence.',
  'Keep the language of the original text unless asked to translate.',
].join(' ');

const TONE_HINT: Record<EditorAiTone, string> = {
  professional: 'professional and polished',
  casual: 'casual and relaxed',
  friendly: 'warm and friendly',
  confident: 'confident and assertive',
  straightforward: 'plain, direct and to the point',
  persuasive: 'persuasive',
  empathetic: 'empathetic and considerate',
};

/** The instruction for an action (no workspace content in here). */
export function editorInstruction(input: Pick<EditorAiInput, 'action' | 'tone' | 'language'>): string {
  switch (input.action) {
    case 'continue':
      return 'Continue writing from where the text ends. Match its style, tone and format. Add one to three paragraphs (or list items if the text ends in a list). Do not repeat the existing text.';
    case 'improve':
      return 'Improve the writing of the selected text: clearer, better flow and word choice, same meaning and roughly the same length. Keep its formatting (lists stay lists).';
    case 'fix':
      return 'Fix spelling, grammar and punctuation in the selected text. Change nothing else: keep wording, meaning, tone and formatting.';
    case 'shorter':
      return 'Make the selected text noticeably shorter (about half the length) while keeping the key points.';
    case 'longer':
      return 'Make the selected text longer (about one and a half to two times) by adding useful detail and examples, without inventing facts about the workspace.';
    case 'tone':
      return `Rewrite the selected text in a ${TONE_HINT[input.tone ?? 'professional']} tone. Keep the meaning and formatting.`;
    case 'simplify':
      return 'Rewrite the selected text in simple language that anyone can understand: short sentences, everyday words, no jargon.';
    case 'translate':
      return `Translate the text into ${input.language ?? 'English'}. Keep the formatting. Translate only; do not add notes.`;
    case 'summarize':
      return 'Summarise the text: a one-sentence overview followed by the key points as a short bulleted list.';
    case 'action_items':
      return 'Extract the action items (tasks, follow-ups, decisions that need doing) from the text. Reply with one Markdown task-list line per item, like "- [ ] Send the proposal to Ada by Friday". Include the owner and due date when the text states them. If there are none, reply with exactly "- [ ] No action items found".';
    case 'explain':
      return 'Explain the text in plain language: what it means, any terms or acronyms, and why it matters. Be concise.';
    case 'brainstorm':
      return 'Brainstorm ideas about the topic: a bulleted list of 8–12 varied, specific ideas, each with a short explanation.';
    case 'draft':
      return 'Write the content the user asks for, ready to drop into the page. Fit the surrounding text when it is given.';
    case 'edit':
      return 'Apply the user\u2019s requested change to the selected text and return the full rewritten text.';
    case 'draft_page':
      return 'Write a complete, well-structured page for the user\u2019s request. Start with a single "# " heading that is the page title, then the body with "##" section headings, lists and tables where helpful. Be practical and specific.';
  }
}

/** System prompt + user turn for an editor action. All workspace content is in dataBlocks. */
export function buildEditorPrompt(input: EditorAiInput): Pick<AiRequest, 'tier' | 'system' | 'messages' | 'temperature' | 'maxOutputTokens'> {
  const parts: string[] = [editorInstruction(input)];
  const prompt = input.prompt?.trim();
  if (prompt && (input.action === 'draft' || input.action === 'draft_page' || input.action === 'edit' || input.action === 'brainstorm')) {
    parts.push(`The user's request: ${prompt}`);
  }
  if (input.pageTitle?.trim() && input.action !== 'draft_page') parts.push(`The page's title:\n${dataBlock('title', input.pageTitle.trim(), 300)}`);

  const selection = input.selection?.trim();
  const context = input.context?.trim();
  const document = input.document?.trim();
  if (selection) {
    parts.push(`Text before the selection, for context only (do not rewrite it):\n${context ? dataBlock('context', context) : '(none)'}`);
    parts.push(`The selected text to work on:\n${dataBlock('selection', selection)}`);
  } else {
    if (context) parts.push(`${input.action === 'continue' ? 'The text so far' : 'Text around the cursor, for context'}:\n${dataBlock('context', context)}`);
    if (document) parts.push(`The page:\n${dataBlock('page', document)}`);
  }

  const creative = input.action === 'continue' || input.action === 'brainstorm' || input.action === 'draft' || input.action === 'draft_page' || input.action === 'longer';
  return {
    tier: input.action === 'draft_page' ? 'smart' : 'fast',
    system: systemPrompt(`You help write and edit pages in the editor. ${MARKDOWN_RULES}`),
    messages: [{ role: 'user', text: parts.join('\n\n') }],
    temperature: input.action === 'fix' || input.action === 'translate' ? 0.1 : creative ? 0.8 : 0.4,
    maxOutputTokens: input.action === 'draft_page' ? 4096 : 2048,
  };
}

/** Strip a code fence the model may wrap its Markdown in despite instructions. */
export function cleanEditorOutput(text: string): string {
  const t = text.trim();
  const fence = /^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i.exec(t);
  return fence ? fence[1].trim() : t;
}

/** A leading "# Title" line of a generated page: the title and the rest of the Markdown. */
export function splitPageTitle(markdown: string): { title: string | null; body: string } {
  const m = /^\s*#\s+(.+?)\s*#*\s*(?:\n|$)/.exec(markdown);
  if (!m) return { title: null, body: markdown };
  return { title: m[1].replace(/[*_`]/g, '').trim().slice(0, 200) || null, body: markdown.slice(m[0].length).replace(/^\s*\n/, '') };
}

/** Task-list lines → item texts (for "Extract action items" → to-do blocks). */
export function parseActionItems(markdown: string): string[] {
  const items: string[] = [];
  for (const raw of cleanEditorOutput(markdown).split('\n')) {
    const m = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]?\]\s*)?(.+)$/.exec(raw);
    if (m && m[1].trim()) items.push(m[1].trim());
  }
  return items;
}
