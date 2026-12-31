'use client';
/**
 * `crm_link` cells (notionprd.md §11): chips for linked CRM records, a read-only preview,
 * the picker and the property settings. Rows store record ids only; labels and fields come
 * from /api/ws/crm/* for the signed-in person, so someone who can see the row but not the
 * contact sees "Restricted record".
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Building2, Check, ExternalLink, Handshake, Loader2, Lock, Search, User, X, type LucideIcon } from 'lucide-react';
import { Popover } from '@/components/workspace/ui/Popover';
import { requestCrmRecords, searchCrmRecords, useCrmLinkStore, useCrmRecord, type CrmSearchResult } from '@/lib/workspace/client/crmLinks';
import { toast } from '@/lib/workspace/client/toast';
import {
  CRM_COLLECTIONS,
  CRM_COLLECTION_LABEL,
  CRM_FIELDS,
  CRM_LABEL_FIELD,
  MAX_CRM_LINKS,
  MISSING_LABEL,
  RESTRICTED_LABEL,
  crmCollectionOf,
  crmFieldDef,
  displayFieldsOf,
  formatCrmField,
  sanitizeCrmLinkValue,
  sanitizeDisplayFields,
  type CrmCollection,
  type CrmRecordView,
} from '@/lib/workspace/shared/crmLink';
import { asStringArray, getRowValue } from '@/lib/workspace/shared/query';
import type { PropertyDef, PropertyValue, RowRecord } from '@/lib/workspace/shared/types';

type CrmLinkProp = PropertyDef & { type: 'crm_link' };

const ICON: Record<CrmCollection, LucideIcon> = { contacts: User, companies: Building2, deals: Handshake };

// ---------------------------------------------------------------------------
// Display
// ---------------------------------------------------------------------------

/** Chips for the linked records; a chip opens the read-only preview. */
export function CrmLinkValue({ prop, value, wrap }: { prop: PropertyDef; value: unknown; wrap?: boolean }) {
  const ids = useMemo(() => sanitizeCrmLinkValue(asStringArray(value)), [value]);
  const collection = prop.type === 'crm_link' ? crmCollectionOf(prop) : null;
  useEffect(() => {
    if (collection && ids.length) requestCrmRecords(collection, ids);
  }, [collection, ids]);
  if (!ids.length) return null;
  if (!collection) return <span className="truncate text-[12px] text-fg-subtle">Choose a CRM collection</span>;
  const fields = displayFieldsOf(prop as CrmLinkProp);
  return (
    <span className={`flex min-w-0 gap-1 ${wrap ? 'flex-wrap' : 'overflow-hidden'}`}>
      {ids.map((id) => (
        <CrmChip key={id} collection={collection} id={id} fields={fields} />
      ))}
    </span>
  );
}

function CrmChip({ collection, id, fields }: { collection: CrmCollection; id: string; fields: string[] }) {
  const record = useCrmRecord(collection, id);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const Icon = record && record.status !== 'ok' ? Lock : ICON[collection];
  const label = !record ? 'Loading…' : record.status === 'ok' ? record.label : record.status === 'restricted' ? RESTRICTED_LABEL : MISSING_LABEL;
  const extra =
    record?.status === 'ok'
      ? fields
          .map((k) => formatCrmField(crmFieldDef(collection, k), record.fields[k]))
          .filter(Boolean)
          .join(' · ')
      : '';
  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setAnchor(anchor ? null : e.currentTarget);
        }}
        onKeyDown={(e) => {
          // Enter/Space preview the record instead of opening the cell editor around it.
          if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
        }}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        aria-label={`${CRM_COLLECTION_LABEL[collection].one}: ${label}${extra ? `, ${extra}` : ''}. Show details`}
        className={`inline-flex max-w-[260px] shrink-0 items-center gap-1 rounded border px-1.5 text-[12px] leading-5 ${
          record && record.status !== 'ok' ? 'border-line bg-surface-2 text-fg-subtle' : 'border-line-strong bg-surface-3 text-fg hover:border-fg-subtle'
        }`}
      >
        <Icon className="h-3 w-3 shrink-0 text-fg-subtle" aria-hidden />
        <span className="truncate">{label}</span>
        {extra && <span className="truncate text-fg-muted">· {extra}</span>}
      </button>
      {anchor && (
        <Popover open anchor={anchor} onClose={() => setAnchor(null)} width={300}>
          <CrmRecordPreview collection={collection} record={record} />
        </Popover>
      )}
    </>
  );
}

/** Read-only preview of one record: whitelisted fields and a link into the CRM. */
export function CrmRecordPreview({ collection, record }: { collection: CrmCollection; record: CrmRecordView | undefined }) {
  const Icon = ICON[collection];
  if (!record) {
    return (
      <p className="flex items-center gap-2 px-2 py-2 text-[13px] text-fg-subtle">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Loading…
      </p>
    );
  }
  if (record.status !== 'ok') {
    return (
      <div className="px-2 py-2">
        <p className="flex items-center gap-1.5 text-[13px] font-medium text-fg">
          <Lock className="h-3.5 w-3.5 text-fg-subtle" aria-hidden /> {record.status === 'restricted' ? RESTRICTED_LABEL : MISSING_LABEL}
        </p>
        <p className="mt-1 text-[12px] text-fg-muted">
          {record.status === 'restricted'
            ? `You don’t have access to this ${CRM_COLLECTION_LABEL[collection].one.toLowerCase()} in the CRM. Ask its owner to share it with you.`
            : `This ${CRM_COLLECTION_LABEL[collection].one.toLowerCase()} was deleted in the CRM.`}
        </p>
      </div>
    );
  }
  const label = CRM_LABEL_FIELD[collection];
  const rows = CRM_FIELDS[collection].filter((f) => f.key !== label).map((f) => ({ f, text: formatCrmField(f, record.fields[f.key]) }));
  return (
    <div className="px-2 py-1.5" aria-label={`${CRM_COLLECTION_LABEL[collection].one} details`}>
      <p className="flex items-center gap-1.5 text-[14px] font-semibold text-fg">
        <Icon className="h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
        <span className="truncate">{record.label}</span>
      </p>
      <p className="mb-2 text-[11px] uppercase tracking-wider text-fg-subtle">{CRM_COLLECTION_LABEL[collection].one} · read-only</p>
      <dl className="space-y-1">
        {rows.map(({ f, text }) => (
          <div key={f.key} className="grid grid-cols-[96px_1fr] gap-2 text-[13px]">
            <dt className="text-fg-muted">{f.label}</dt>
            <dd className="min-w-0 break-words text-fg">
              {!text ? (
                <span className="text-fg-subtle">—</span>
              ) : f.kind === 'email' ? (
                <a href={`mailto:${text}`} className="hover:underline">
                  {text}
                </a>
              ) : f.kind === 'phone' ? (
                <a href={`tel:${text}`} className="hover:underline">
                  {text}
                </a>
              ) : (
                text
              )}
            </dd>
          </div>
        ))}
      </dl>
      <a href={record.href} target="_blank" rel="noopener" className="btn btn-secondary btn-sm mt-3 w-full justify-center">
        <ExternalLink className="h-3.5 w-3.5" aria-hidden /> Open in CRM
      </a>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Picker
// ---------------------------------------------------------------------------

/** Search the CRM and toggle linked records. Saves ids only. */
export function CrmLinkEditor({ row, prop, onSave }: { row: RowRecord; prop: PropertyDef; onSave: (value: PropertyValue) => void }) {
  const collection = prop.type === 'crm_link' ? crmCollectionOf(prop) : null;
  const [selected, setSelected] = useState<string[]>(() => sanitizeCrmLinkValue(asStringArray(getRowValue(row, prop))));
  const [q, setQ] = useState('');
  const [result, setResult] = useState<CrmSearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const records = useCrmLinkStore((s) => s.records);
  const listId = useRef(`crm-results-${Math.random().toString(36).slice(2)}`).current;

  useEffect(() => {
    if (!collection) return;
    const ctrl = new AbortController();
    setLoading(true);
    const t = setTimeout(() => {
      searchCrmRecords(collection, q.trim(), ctrl.signal)
        .then((r) => {
          setResult(r);
          setError(null);
        })
        .catch((err: unknown) => {
          if (ctrl.signal.aborted) return;
          setError(err instanceof Error ? err.message : 'Could not search the CRM.');
        })
        .finally(() => !ctrl.signal.aborted && setLoading(false));
    }, q ? 250 : 0);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [collection, q]);

  if (!collection) return <p className="px-2 py-1.5 text-[13px] text-fg-subtle">Choose a CRM collection for this property first.</p>;
  const names = CRM_COLLECTION_LABEL[collection];

  const toggle = (id: string) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    if (next.length > MAX_CRM_LINKS) return toast.error(`Link at most ${MAX_CRM_LINKS} records.`);
    setSelected(next);
    onSave(sanitizeCrmLinkValue(next));
  };

  const hits = result?.records || [];
  const shownSelected = selected.filter((id) => !hits.some((h) => h.id === id));
  return (
    <div>
      <div className="relative p-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-fg-subtle" aria-hidden />
        <input
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={`Search ${names.many.toLowerCase()}…`}
          aria-label={`Search CRM ${names.many.toLowerCase()}`}
          aria-controls={listId}
          className="input h-8 pl-7"
        />
      </div>
      <div id={listId} role="listbox" aria-multiselectable="true" aria-label={`CRM ${names.many.toLowerCase()}`} className="max-h-72 overflow-y-auto">
        {shownSelected.map((id) => {
          const r = records[`${collection}/${id}`];
          return (
            <PickerRow
              key={id}
              selected
              label={r?.status === 'ok' ? r.label : r ? (r.status === 'restricted' ? RESTRICTED_LABEL : MISSING_LABEL) : 'Loading…'}
              sub=""
              icon={r && r.status !== 'ok' ? Lock : ICON[collection]}
              onClick={() => toggle(id)}
            />
          );
        })}
        {hits.map((r) => (
          <PickerRow
            key={r.id}
            selected={selected.includes(r.id)}
            label={r.label}
            sub={displayFieldsOf(prop as CrmLinkProp)
              .map((k) => formatCrmField(crmFieldDef(collection, k), r.fields[k]))
              .filter(Boolean)
              .join(' · ')}
            icon={ICON[collection]}
            onClick={() => toggle(r.id)}
          />
        ))}
        {loading && !hits.length && (
          <p className="flex items-center gap-2 px-2 py-2 text-[13px] text-fg-subtle">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Searching…
          </p>
        )}
        {!loading && !error && result && !hits.length && (
          <p className="px-2 py-2 text-[13px] text-fg-subtle">{q ? `No ${names.many.toLowerCase()} match “${q}”.` : `No ${names.many.toLowerCase()} you can see yet.`}</p>
        )}
        {error && <p className="px-2 py-2 text-[13px] text-rose-300">{error}</p>}
      </div>
      {result?.truncated && (
        <p className="border-t border-line px-2 py-1.5 text-[11px] text-fg-subtle">Searching your {result.scanned} newest {names.many.toLowerCase()}. Older ones won’t appear here.</p>
      )}
    </div>
  );
}

function PickerRow({ selected, label, sub, icon: Icon, onClick }: { selected: boolean; label: string; sub: string; icon: LucideIcon; onClick: () => void }) {
  return (
    <button type="button" role="option" aria-selected={selected} onClick={onClick} className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left hover:bg-surface-3 focus-visible:bg-surface-3">
      <Icon className="h-3.5 w-3.5 shrink-0 text-fg-subtle" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] text-fg">{label}</span>
        {sub && <span className="block truncate text-[11px] text-fg-muted">{sub}</span>}
      </span>
      {selected ? <Check className="h-3.5 w-3.5 text-accent-fg" aria-hidden /> : null}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Property settings
// ---------------------------------------------------------------------------

/** Collection (whitelisted) and the fields shown on chips. */
export function CrmLinkSettings({ prop, onChange }: { prop: PropertyDef; onChange: (next: PropertyDef) => void }) {
  if (prop.type !== 'crm_link') return null;
  const collection = crmCollectionOf(prop);
  const fields = displayFieldsOf(prop);
  return (
    <div className="space-y-1 px-1 pb-1">
      <label className="block">
        <span className="px-1 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">CRM collection</span>
        <select
          className="input mt-0.5 h-8 text-[13px]"
          value={collection || ''}
          onChange={(e) => {
            const next = e.target.value as CrmCollection;
            if (next === collection) return;
            if (collection && !window.confirm('Switch collection? Records already linked in this property will show as restricted or deleted.')) return;
            onChange({ ...prop, crmCollection: next, displayFields: sanitizeDisplayFields(next, undefined) });
          }}
        >
          {!collection && <option value="">Choose…</option>}
          {CRM_COLLECTIONS.map((c) => (
            <option key={c} value={c}>
              {CRM_COLLECTION_LABEL[c].many}
            </option>
          ))}
        </select>
      </label>
      {collection && (
        <fieldset>
          <legend className="px-1 pt-1 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">Show on chips</legend>
          {CRM_FIELDS[collection]
            .filter((f) => f.key !== CRM_LABEL_FIELD[collection])
            .map((f) => (
              <label key={f.key} className="flex h-7 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-3">
                <input
                  type="checkbox"
                  checked={fields.includes(f.key)}
                  onChange={(e) =>
                    onChange({ ...prop, displayFields: sanitizeDisplayFields(collection, e.target.checked ? [...fields, f.key] : fields.filter((k) => k !== f.key)) })
                  }
                />
                {f.label}
              </label>
            ))}
          <p className="px-1 pt-1 text-[11px] leading-snug text-fg-subtle">Rows store record ids only. Each person sees the details they’re allowed to see in the CRM.</p>
        </fieldset>
      )}
    </div>
  );
}
