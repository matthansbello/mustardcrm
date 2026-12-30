'use client';

import React, { useState } from 'react';
import { GitBranch, ListTree } from 'lucide-react';
import { MenuItem } from '@/components/workspace/ui/Popover';
import { wsApi } from '@/lib/workspace/client/api';
import { toast } from '@/lib/workspace/client/toast';
import type { Database } from '@/lib/workspace/shared/types';

/**
 * Menu items that switch sub-items and dependencies on or off for a database. Turning one on
 * adds a pair of self-relations; turning it off keeps the properties (and their data).
 */
export function WorkItemSettings({ database, editable, onDone }: { database: Database; editable: boolean; onDone?: () => void }) {
  const [busy, setBusy] = useState(false);
  if (!editable) return null;
  const toggle = async (action: 'set_sub_items' | 'set_dependencies', enabled: boolean) => {
    setBusy(true);
    try {
      await wsApi.databaseSchema(database.id, { action, enabled });
      toast.success(
        action === 'set_sub_items'
          ? enabled
            ? 'Sub-items on: “Parent item” and “Sub-items” properties added.'
            : 'Sub-items off. The properties are kept; delete them if you no longer need them.'
          : enabled
            ? 'Dependencies on: “Blocked by” and “Blocking” properties added.'
            : 'Dependencies off. The properties are kept.'
      );
      onDone?.();
    } catch (err) {
      toast.error(err, 'Could not change that setting.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <MenuItem icon={ListTree} disabled={busy} active={!!database.subItems} onClick={() => void toggle('set_sub_items', !database.subItems)}>
        {database.subItems ? 'Turn off sub-items' : 'Sub-items'}
      </MenuItem>
      <MenuItem icon={GitBranch} disabled={busy} active={!!database.dependencies} onClick={() => void toggle('set_dependencies', !database.dependencies)}>
        {database.dependencies ? 'Turn off dependencies' : 'Dependencies'}
      </MenuItem>
    </>
  );
}
