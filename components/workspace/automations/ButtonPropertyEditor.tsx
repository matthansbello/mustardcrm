'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { AutomationAction, Database, PropertyDef } from '@/lib/workspace/shared/types';
import { ALL_ACTION_TYPES, ActionListEditor } from './ActionEditors';

/**
 * Settings for a `button` property: the actions a click runs on the row (the same action
 * engine as automations). Edits are kept locally and passed to `onChange` debounced (and on
 * close), so typing a message isn't one schema write per keystroke. `onLabelChange` is
 * optional (button text; defaults to the property name).
 */
export function ButtonPropertyEditor({
  database,
  property,
  onChange,
  onLabelChange,
  readOnly,
}: {
  database: Database;
  property: PropertyDef & { type: 'button' };
  onChange: (actions: AutomationAction[]) => void;
  onLabelChange?: (label: string) => void;
  readOnly?: boolean;
}) {
  const [actions, setActions] = useState<AutomationAction[]>(property.actions || []);
  const pending = useRef<AutomationAction[] | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    if (!pending.current) return;
    const t = setTimeout(() => {
      if (pending.current) onChangeRef.current(pending.current);
      pending.current = null;
    }, 600);
    return () => clearTimeout(t);
  }, [actions]);

  // Flush on close.
  useEffect(
    () => () => {
      if (pending.current) onChangeRef.current(pending.current);
    },
    []
  );

  const update = (next: AutomationAction[]) => {
    pending.current = next;
    setActions(next);
  };

  return (
    <div className="w-[min(92vw,560px)] space-y-3 p-3">
      {onLabelChange && (
        <label className="block">
          <span className="label">Button text</span>
          <input
            defaultValue={property.label || ''}
            placeholder={property.name}
            maxLength={60}
            disabled={readOnly}
            onBlur={(e) => e.target.value !== (property.label || '') && onLabelChange(e.target.value)}
            className="input h-8 text-[13px]"
          />
        </label>
      )}
      <div>
        <p className="label">When clicked</p>
        <ActionListEditor actions={actions} onChange={update} database={database} allowed={ALL_ACTION_TYPES} readOnly={readOnly} />
      </div>
      <p className="hint">
        Buttons run with the clicker’s access. Steps like Edit property or Archive page act on the row the button is on. For more, add an automation with the “Button clicked” trigger.
      </p>
    </div>
  );
}
