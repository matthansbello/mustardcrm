'use client';

import { Modal } from '@/components/ui/Modal';

const GROUPS: { title: string; items: [string, string][] }[] = [
  {
    title: 'Workspace',
    items: [
      ['⌘ K', 'Search / quick find'],
      ['⌘ J', 'Ask AI / workspace agent'],
      ['⌘ \\', 'Show or hide the sidebar'],
      ['⌥ N', 'New private page'],
      ['?', 'This cheat sheet'],
    ],
  },
  {
    title: 'Editor',
    items: [
      ['/', 'Insert a block (slash menu)'],
      ['@', 'Mention a person, page or date'],
      ['# / ## / ###', 'Heading 1–3'],
      ['- or *', 'Bulleted list'],
      ['1.', 'Numbered list'],
      ['[]', 'To-do'],
      ['>', 'Toggle list'],
      ['```', 'Code block'],
      ['⌘ B / ⌘ I / ⌘ U', 'Bold / italic / underline'],
      ['⌘ Z / ⌘ ⇧ Z', 'Undo / redo'],
      ['Tab / ⇧ Tab', 'Indent / outdent'],
    ],
  },
  {
    title: 'Databases',
    items: [
      ['↑ ↓ ← →', 'Move between cells'],
      ['↵', 'Edit cell / open row'],
      ['Esc', 'Stop editing / close peek'],
      ['⌫', 'Clear selected cell'],
    ],
  },
];

export function ShortcutsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal isOpen={open} onClose={onClose} title="Keyboard shortcuts" size="md" description="On Windows and Linux, use Ctrl instead of ⌘ and Alt instead of ⌥.">
      <div className="space-y-5">
        {GROUPS.map((g) => (
          <section key={g.title}>
            <h3 className="mb-2 font-sans text-[11px] font-medium uppercase tracking-wider text-fg-subtle">{g.title}</h3>
            <dl className="divide-y divide-line rounded-lg border border-line">
              {g.items.map(([keys, label]) => (
                <div key={label} className="flex items-center justify-between gap-4 px-3 py-2 text-sm">
                  <dt className="text-fg-muted">{label}</dt>
                  <dd className="flex gap-1">
                    {keys.split(' / ').map((k) => (
                      <span key={k} className="kbd">{k}</span>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
