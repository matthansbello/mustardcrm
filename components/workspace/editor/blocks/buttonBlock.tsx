'use client';

import React, { createContext, useContext, useMemo, useState } from 'react';
import { insertOrUpdateBlockForSlashMenu } from '@blocknote/core';
import { createReactBlockSpec, type DefaultReactSuggestionItem } from '@blocknote/react';
import { Loader2, MousePointerClick, Settings2 } from 'lucide-react';
import { ActionListEditor } from '@/components/workspace/automations/ActionEditors';
import { Popover, usePopover } from '@/components/workspace/ui/Popover';
import { automationsApi } from '@/lib/workspace/client/automationsApi';
import { toast } from '@/lib/workspace/client/toast';
import { BLOCK_ACTIONS } from '@/lib/workspace/core/automations/engine';
import type { AutomationAction } from '@/lib/workspace/shared/types';
import { PublicRenderContext } from '../schema';

/**
 * Button block (notionprd.md §8.2): runs a list of actions not tied to a row — notify, add a
 * page, send email, call a webhook, post to Google Chat — through the automation engine
 * (/api/ws/automations/run, kind 'block'), with the clicker's access. Actions are stored as
 * JSON in the block's props (they travel with the page content).
 *
 * The page hosting the block comes from ButtonBlockHostContext when the editor provides it,
 * else from the /p/{pageId} URL.
 */
export const ButtonBlockHostContext = createContext<string | null>(null);

const MAX_ACTIONS_JSON = 20_000;

function parseActions(raw: string): AutomationAction[] {
  try {
    const parsed: unknown = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? (parsed as AutomationAction[]).filter((a) => a && typeof a === 'object' && BLOCK_ACTIONS.includes(a.type)) : [];
  } catch {
    return [];
  }
}

function hostPageIdFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  return /\/p\/([A-Za-z0-9_-]+)/.exec(window.location.pathname)?.[1] ?? null;
}

function ButtonBlockView({ label, actionsJson, editable, onUpdate }: { label: string; actionsJson: string; editable: boolean; onUpdate: (props: { label?: string; actions?: string }) => void }) {
  const publicRender = useContext(PublicRenderContext);
  const hostFromContext = useContext(ButtonBlockHostContext);
  const actions = useMemo(() => parseActions(actionsJson), [actionsJson]);
  const settings = usePopover();
  const [busy, setBusy] = useState(false);
  const text = label || 'Button';

  const run = async () => {
    const pageId = hostFromContext || hostPageIdFromUrl();
    if (!pageId) return toast.error('Open the page to use this button.');
    if (!actions.length) return toast.show(editable ? 'This button has no actions yet — use the settings icon next to it.' : 'This button has no actions yet.');
    setBusy(true);
    try {
      const res = await automationsApi.run({ kind: 'block', pageId, label: text, actions });
      if (res.ok) toast.success(`${text}: done.`);
      else toast.error(res.error || `${text} didn’t finish.`);
    } catch (err) {
      toast.error(err, `Could not run ${text}.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div contentEditable={false} className="group flex w-full items-center gap-1.5 py-0.5">
      <button
        type="button"
        onClick={run}
        disabled={busy || !!publicRender}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-[13px] font-medium text-fg hover:border-line-strong hover:bg-surface-3 disabled:opacity-60"
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MousePointerClick className="h-3.5 w-3.5 text-fg-subtle" />}
        {text}
      </button>
      {editable && !publicRender && (
        <>
          <button type="button" aria-label="Button settings" onClick={settings.toggle} className="btn btn-ghost btn-icon btn-sm text-fg-subtle opacity-0 group-hover:opacity-100 focus:opacity-100">
            <Settings2 className="h-3.5 w-3.5" />
          </button>
          <Popover open={settings.open} anchor={settings.anchor} onClose={settings.close}>
            <ButtonBlockSettings label={label} actions={actions} onSave={(next) => onUpdate(next)} onDone={settings.close} />
          </Popover>
        </>
      )}
    </div>
  );
}

function ButtonBlockSettings({ label, actions, onSave, onDone }: { label: string; actions: AutomationAction[]; onSave: (p: { label: string; actions: string }) => void; onDone: () => void }) {
  const [draftLabel, setDraftLabel] = useState(label);
  const [draft, setDraft] = useState<AutomationAction[]>(actions);
  const save = () => {
    const json = JSON.stringify(draft);
    if (json.length > MAX_ACTIONS_JSON) return toast.error('These actions are too large for a button block.');
    onSave({ label: draftLabel.trim().slice(0, 60) || 'Button', actions: json });
    onDone();
  };
  return (
    <div className="w-[min(92vw,560px)] space-y-3 p-3" onKeyDown={(e) => e.stopPropagation()}>
      <label className="block">
        <span className="label">Button text</span>
        <input value={draftLabel} maxLength={60} onChange={(e) => setDraftLabel(e.target.value)} className="input h-8 text-[13px]" />
      </label>
      <div>
        <p className="label">When clicked</p>
        <ActionListEditor actions={draft} onChange={setDraft} database={null} allowed={[...BLOCK_ACTIONS]} />
      </div>
      <p className="hint">Runs with the access of whoever clicks it (they need edit access to this page).</p>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn btn-secondary btn-sm" onClick={onDone}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary btn-sm" onClick={save}>
          Save
        </button>
      </div>
    </div>
  );
}

/** Block spec: register as `button: ButtonBlock()` in workspaceSchema. */
export const ButtonBlock = createReactBlockSpec(
  {
    type: 'button',
    propSchema: {
      label: { default: 'Button' },
      /** JSON array of AutomationAction (block actions only). */
      actions: { default: '[]' },
    },
    content: 'none',
  },
  {
    render: ({ block, editor }) => (
      <ButtonBlockView
        label={block.props.label}
        actionsJson={block.props.actions}
        editable={editor.isEditable}
        onUpdate={(props) => editor.updateBlock(block, { props })}
      />
    ),
  }
);

/** Slash-menu item ("/button"). Pass the page editor. */
export function buttonSlashItem(editor: unknown, group = 'Workspace'): DefaultReactSuggestionItem {
  return {
    title: 'Button',
    subtext: 'Run actions with one click: notify, add a page, email, webhook, Google Chat',
    aliases: ['button', 'action', 'automation', 'trigger'],
    group,
    icon: <MousePointerClick className="h-[18px] w-[18px]" />,
    // Custom block types aren't in the helper's default-schema typing (same as schema.tsx's other blocks).
    onItemClick: () => insertOrUpdateBlockForSlashMenu(editor as never, { type: 'button', props: { label: 'Button', actions: '[]' } } as never),
  };
}
