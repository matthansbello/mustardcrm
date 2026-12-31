'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ArrowUpDown,
  CalendarDays,
  ChartColumn,
  ClipboardList,
  Columns3,
  Copy,
  Download,
  Eye,
  EyeOff,
  Filter,
  GanttChart,
  Kanban,
  LayoutGrid,
  LayoutList,
  Loader2,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Square,
  Table2,
  Trash2,
  Upload,
  X,
  type LucideIcon,
} from 'lucide-react';
import { MenuItem, MenuLabel, MenuSeparator, Popover } from '@/components/workspace/ui/Popover';
import { wsApi } from '@/lib/workspace/client/api';
import { downloadCsv, importCsv, rowsToCsv } from '@/lib/workspace/client/csv';
import { deleteView, saveView, updateDatabase, updateView } from '@/lib/workspace/client/hooks';
import { useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';
import { newId } from '@/lib/workspace/shared/ids';
import { isGroupable, runQuery } from '@/lib/workspace/shared/query';
import { bySortKey, keyAfter, keyBefore, lastKey } from '@/lib/workspace/shared/sortKey';
import type { Database, DatabaseView as View, PropertyDef, PropertyValue, ViewType } from '@/lib/workspace/shared/types';
import { resolveCalendarConfig, resolveChartConfig, resolveGalleryConfig, resolveTimelineConfig } from '@/lib/workspace/shared/views/config';
import { defaultFormConfig } from '@/lib/workspace/shared/views/form';
import { BoardView, boardGroupProperty, ListView } from './BoardListViews';
import { countConditions, FilterEditor, SortEditor } from './FilterSortEditors';
import { PropertyTypeIcon } from './PropertyMenus';
import { RowPeek } from './RowPeek';
import { AutomationsButton } from '@/components/workspace/automations/AutomationsButton';
import { SheetsExportSettings } from '@/components/workspace/integrations/SheetsExportSettings';
import { RowTemplatesMenu } from './RowTemplatesMenu';
import { WorkItemSettings } from './WorkItemSettings';
import { TableView } from './TableView';
import { FormulaEditorHost } from './FormulaEditor';
import { useDatabaseData } from './useDatabaseData';
import { combineWithTempFilter, useAiTempFilterStore } from '@/lib/workspace/client/aiTempFilter';
import { AiTempFilterBanner } from '@/components/workspace/ai/AiTempFilterBanner';
import { AiGenerateRowsMenuItem } from '@/components/workspace/ai/AiEntryPoints';
// Calendar, timeline, gallery, chart and form are code-split (loaded on first use).
import { CalendarView, ChartView, FormView, GalleryView, TimelineView } from './views/lazy';
import { VIEW_TYPES_WITH_SETTINGS, ViewSettings } from './views/ViewSettings';

const VIEW_ICON: Record<ViewType, LucideIcon> = {
  table: Table2,
  board: Kanban,
  list: LayoutList,
  calendar: CalendarDays,
  timeline: GanttChart,
  gallery: LayoutGrid,
  chart: ChartColumn,
  form: ClipboardList,
};
const VIEW_LABEL: Record<ViewType, string> = {
  table: 'Table',
  board: 'Board',
  list: 'List',
  calendar: 'Calendar',
  timeline: 'Timeline',
  gallery: 'Gallery',
  chart: 'Chart',
  form: 'Form',
};
/** Order of layouts in the add-view menu and the layout switcher. */
const VIEW_TYPES: ViewType[] = ['table', 'board', 'list', 'calendar', 'timeline', 'gallery', 'chart', 'form'];

/**
 * Type-specific settings a view needs when it becomes `type` (new view or layout switch).
 * Existing settings are kept; a form's publish state is never touched here (server-only).
 */
function layoutDefaults(database: Database, view: Pick<View, 'calendar' | 'timeline' | 'gallery' | 'chart' | 'form'>, type: ViewType): Partial<View> {
  switch (type) {
    case 'calendar':
      return view.calendar ? {} : { calendar: resolveCalendarConfig(database, view) };
    case 'timeline':
      return view.timeline ? {} : { timeline: resolveTimelineConfig(database, view) };
    case 'gallery':
      return view.gallery ? {} : { gallery: resolveGalleryConfig(database, view) };
    case 'chart':
      return view.chart ? {} : { chart: resolveChartConfig(database, view) };
    case 'form':
      return view.form ? {} : { form: defaultFormConfig(database) };
    default:
      return {};
  }
}

/** Build a new view document for a database. */
function makeView(database: Database, type: ViewType, uid: string, after: string | null, name?: string): View {
  const now = new Date().toISOString();
  const visible = database.propertyOrder.filter((id) => id !== database.titlePropertyId);
  const group = type === 'board' ? database.propertyOrder.map((id) => database.properties[id]).find((p) => p && (p.type === 'status' || p.type === 'select')) : null;
  return {
    ...layoutDefaults(database, {}, type),
    id: newId(),
    workspaceId: database.workspaceId,
    databaseId: database.id,
    containerPageId: database.containerPageId,
    name: name || VIEW_LABEL[type],
    type,
    sortKey: keyAfter(after),
    filter: null,
    sorts: [],
    groupBy: group ? { propertyId: group.id, hideEmpty: false } : null,
    visibleProperties: type === 'list' || type === 'gallery' || type === 'calendar' ? visible.slice(0, 3) : visible,
    propertyWidths: {},
    calculations: {},
    openPagesIn: 'side_peek',
    createdAt: now,
    createdBy: uid,
    updatedAt: now,
    updatedBy: uid,
  };
}

/**
 * A database rendered through one of its views (table / board / list, and the Phase 3
 * calendar / timeline / gallery / chart / form views in ./views), with the toolbar for
 * filters, sorts, grouping, view settings, visible properties, search, CSV and new rows.
 * Used for full-page databases, inline databases and linked views in the editor.
 */
export function DatabaseView({
  databaseId,
  embedded = false,
  initialViewId,
  onViewChange,
}: {
  databaseId: string;
  embedded?: boolean;
  /** A database block (linked view / dashboard widget) opens on the view it was left on. */
  initialViewId?: string;
  onViewChange?: (viewId: string) => void;
}) {
  const router = useRouter();
  const workspaceId = useWorkspaceStore((s) => s.workspace?.id || '');
  const uid = useWorkspaceStore((s) => s.member?.uid || '');
  const { database, container, views, rows, pagesById, ctx, editable, loading, error, querySchema, templates } = useDatabaseData(databaseId);

  const sortedViews = useMemo(() => [...views].sort(bySortKey), [views]);
  const [viewId, setViewIdState] = useState<string | null>(initialViewId || null);
  const setViewId = (id: string) => {
    setViewIdState(id);
    if (id !== initialViewId) onViewChange?.(id);
  };
  const view = sortedViews.find((v) => v.id === viewId) || sortedViews[0] || null;

  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [peekId, setPeekId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Popover anchors.
  const [filterAnchor, setFilterAnchor] = useState<HTMLElement | null>(null);
  const [sortAnchor, setSortAnchor] = useState<HTMLElement | null>(null);
  const [propsAnchor, setPropsAnchor] = useState<HTMLElement | null>(null);
  const [groupAnchor, setGroupAnchor] = useState<HTMLElement | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLElement | null>(null);
  const [addViewAnchor, setAddViewAnchor] = useState<HTMLElement | null>(null);
  const [settingsAnchor, setSettingsAnchor] = useState<HTMLElement | null>(null);
  const [tabMenu, setTabMenu] = useState<{ view: View; anchor: HTMLElement } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Smart search (Phase 4): a temporary AI filter on top of the view, never saved to it.
  const aiTemp = useAiTempFilterStore((s) => (embedded ? undefined : s.byDatabase[databaseId]));
  const visibleRows = useMemo(() => {
    if (!database || !view) return [];
    const { filter, sorts } = combineWithTempFilter(view.filter, view.sorts, aiTemp);
    return runQuery({ rows, schema: querySchema, filter, sorts, search, ctx });
  }, [rows, database, view, search, ctx, querySchema, aiTemp]);

  // A full-page database creates a default view server-side; repair one that has none
  // (e.g. its last view was deleted) so it always renders.
  useEffect(() => {
    if (database && !loading && editable && views.length === 0) {
      void saveView(makeView(database, 'table', uid, null)).catch(() => undefined);
    }
  }, [database, loading, editable, views.length, uid]);

  const openRow = useCallback(
    (id: string) => {
      if (view?.openPagesIn === 'full_page') router.push(pageHref(workspaceId, id));
      else setPeekId(id);
    },
    [view?.openPagesIn, router, workspaceId]
  );

  const stepPeek = (delta: -1 | 1) => {
    const i = visibleRows.findIndex((r) => r.id === peekId);
    const next = visibleRows[i + delta];
    if (next) setPeekId(next.id);
  };

  const newRow = async (initial?: Record<string, PropertyValue>, opts: { blank?: boolean } = {}) => {
    if (!database) return;
    try {
      // New rows go to the end of manual order; filters that are simple equalities pre-fill
      // so the row stays visible in the current view.
      const sortKey = keyAfter(lastKey(rows));
      const properties: Record<string, PropertyValue> = { ...prefillFromFilter(view), ...(initial || {}) };
      // The database's default template (if it still exists) fills in the rest.
      const defaultTemplate = !opts.blank && database.defaultTemplateId ? templates.find((t) => t.id === database.defaultTemplateId) : undefined;
      const res = defaultTemplate
        ? await wsApi.templateAction(database.id, { action: 'instantiate', templateId: defaultTemplate.id, properties })
        : await wsApi.createPage({ parent: { type: 'database', id: database.id }, kind: 'page', sortKey, properties });
      if (res.page) {
        if (view?.openPagesIn === 'full_page') router.push(pageHref(workspaceId, res.page.id));
        else setPeekId(res.page.id);
      }
    } catch (err) {
      toast.error(err, 'Could not add a row.');
    }
  };

  const deleteRows = async (ids: string[]) => {
    if (!window.confirm(`Move ${ids.length} row${ids.length === 1 ? '' : 's'} to the trash?`)) return;
    setBusy('Deleting…');
    let failed = 0;
    for (const id of ids) {
      try {
        await wsApi.pageAction(id, { action: 'trash' });
      } catch {
        failed++;
      }
    }
    setBusy(null);
    if (failed) toast.error(null, `${failed} row${failed === 1 ? '' : 's'} could not be deleted.`);
    else toast.success(`Moved ${ids.length} row${ids.length === 1 ? '' : 's'} to the trash.`);
  };

  const addView = async (type: ViewType) => {
    setAddViewAnchor(null);
    if (!database) return;
    const v = makeView(database, type, uid, sortedViews.at(-1)?.sortKey ?? null);
    try {
      await saveView(v);
      setViewId(v.id);
    } catch (err) {
      toast.error(err, 'Could not add the view.');
    }
  };

  const exportCsv = () => {
    setMoreAnchor(null);
    if (!database || !view) return;
    const columns = [database.titlePropertyId, ...view.visibleProperties.filter((id) => id !== database.titlePropertyId)]
      // Query schema: rollups and formulas export as their computed values.
      .map((id) => querySchema[id] ?? database.properties[id])
      .filter((p): p is PropertyDef => !!p);
    downloadCsv(`${database.title || 'Untitled'} - ${view.name}.csv`, rowsToCsv(visibleRows, columns, ctx));
  };

  const onImport = async (file: File | undefined) => {
    if (!file || !database) return;
    setBusy('Importing…');
    try {
      const n = await importCsv(database, file, (done, total) => setBusy(`Importing ${done} of ${total}…`));
      toast.success(`Imported ${n} row${n === 1 ? '' : 's'}.`);
    } catch (err) {
      toast.error(err, 'Could not import that CSV.');
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  if (error) return <div className="alert alert-error my-2">{error}</div>;
  if (loading || !database) {
    return (
      <div className="flex h-24 items-center justify-center text-fg-subtle" contentEditable={false}>
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const filterCount = countConditions(view?.filter);
  /** Props shared by the Phase 3 views (they render the filtered/sorted rows). */
  const phase3Props = (v: View) => ({
    database,
    view: v,
    schema: querySchema,
    rows: visibleRows,
    pagesById,
    ctx,
    editable,
    workspaceId,
    onOpenRow: openRow,
    onNewRow: (init?: Record<string, PropertyValue>) => void newRow(init),
  });
  const groupProp = view?.type === 'board' ? boardGroupProperty(database, view) : null;
  const showTitle = embedded;

  return (
    <div className="ws-database not-prose" contentEditable={false} data-database-id={database.id}>
      <FormulaEditorHost />
      {showTitle && (
        <div className="mb-1 flex items-center gap-2">
          {editable ? (
            <input
              defaultValue={database.title}
              key={database.title}
              placeholder="Untitled database"
              aria-label="Database title"
              onBlur={(e) => {
                const t = e.target.value.trim();
                if (t !== database.title) void updateDatabase(database.id, { title: t }).catch((err) => toast.error(err));
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              className="min-w-0 flex-1 bg-transparent font-display text-xl font-bold text-fg outline-none placeholder:text-fg-subtle"
            />
          ) : (
            <h3 className="font-display text-xl font-bold text-fg">{database.title || 'Untitled database'}</h3>
          )}
          {container && !database.inline && (
            <Link href={pageHref(workspaceId, container.id)} className="btn btn-ghost btn-sm shrink-0">
              Open
            </Link>
          )}
        </div>
      )}

      {aiTemp && <AiTempFilterBanner databaseId={databaseId} filter={aiTemp} />}
      {/* Tabs + toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-line pb-1">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto" role="tablist" aria-label="Views">
          {sortedViews.map((v) => {
            const Icon = VIEW_ICON[v.type] || Table2;
            const active = v.id === view?.id;
            return (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={(e) => (active && editable ? setTabMenu({ view: v, anchor: e.currentTarget }) : setViewId(v.id))}
                onContextMenu={(e) => {
                  if (!editable) return;
                  e.preventDefault();
                  setTabMenu({ view: v, anchor: e.currentTarget });
                }}
                className={`flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[13px] ${active ? 'bg-surface-2 text-fg' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
              >
                <Icon className="h-3.5 w-3.5" />
                {v.name}
              </button>
            );
          })}
          {editable && (
            <button type="button" aria-label="Add a view" onClick={(e) => setAddViewAnchor(e.currentTarget)} className="btn btn-ghost btn-icon btn-sm shrink-0">
              <Plus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {view && (
          <div className="flex items-center gap-0.5">
            {view.type !== 'form' && <ToolbarButton icon={Filter} label="Filter" count={filterCount} onClick={(e) => setFilterAnchor(e.currentTarget)} />}
            {view.type !== 'form' && view.type !== 'chart' && (
              <ToolbarButton icon={ArrowUpDown} label="Sort" count={view.sorts.length} onClick={(e) => setSortAnchor(e.currentTarget)} />
            )}
            {view.type === 'board' && <ToolbarButton icon={Columns3} label="Group" onClick={(e) => setGroupAnchor(e.currentTarget)} />}
            {VIEW_TYPES_WITH_SETTINGS.has(view.type) && <ToolbarButton icon={SlidersHorizontal} label="Settings" onClick={(e) => setSettingsAnchor(e.currentTarget)} />}
            {view.type !== 'form' && view.type !== 'chart' && view.type !== 'timeline' && (
              <ToolbarButton icon={Eye} label="Properties" onClick={(e) => setPropsAnchor(e.currentTarget)} />
            )}
            {view.type === 'form' ? null : searchOpen ? (
              <div className="flex h-8 items-center gap-1 rounded-md border border-line bg-surface px-2">
                <Search className="h-3.5 w-3.5 text-fg-subtle" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setSearch('');
                      setSearchOpen(false);
                    }
                  }}
                  placeholder="Search rows…"
                  aria-label="Search rows"
                  className="w-32 bg-transparent text-[13px] text-fg outline-none sm:w-44"
                />
                <button
                  type="button"
                  aria-label="Close search"
                  onClick={() => {
                    setSearch('');
                    setSearchOpen(false);
                  }}
                  className="text-fg-subtle hover:text-fg"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ) : (
              <ToolbarButton icon={Search} label="Search" iconOnly onClick={() => setSearchOpen(true)} />
            )}
            {container && <AutomationsButton database={database} container={container} editable={editable} />}
            <ToolbarButton icon={MoreHorizontal} label="More" iconOnly onClick={(e) => setMoreAnchor(e.currentTarget)} />
            {editable && (
              <span className="ml-1">
                <RowTemplatesMenu
                  database={database}
                  templates={templates}
                  editable={editable}
                  onNewRow={() => void newRow()}
                  onBlankRow={() => void newRow(undefined, { blank: true })}
                  onOpenRow={openRow}
                />
              </span>
            )}
          </div>
        )}
      </div>

      {busy && (
        <p className="mt-2 flex items-center gap-2 text-[12px] text-fg-muted">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> {busy}
        </p>
      )}
      {search && (
        <p className="mt-2 text-[12px] text-fg-subtle">
          {visibleRows.length} of {rows.length} rows match “{search}”.
        </p>
      )}

      <div className="mt-2">
        {!view ? (
          <p className="py-6 text-center text-sm text-fg-subtle">This database has no views yet.</p>
        ) : view.type === 'board' ? (
          <BoardView database={database} view={view} rows={visibleRows} pagesById={pagesById} ctx={ctx} editable={editable} onOpenRow={openRow} onNewRow={(init) => void newRow(init)} />
        ) : view.type === 'list' ? (
          <ListView database={database} view={view} rows={visibleRows} pagesById={pagesById} ctx={ctx} editable={editable} onOpenRow={openRow} onNewRow={(init) => void newRow(init)} />
        ) : view.type === 'calendar' ? (
          <CalendarView {...phase3Props(view)} />
        ) : view.type === 'timeline' ? (
          <TimelineView {...phase3Props(view)} />
        ) : view.type === 'gallery' ? (
          <GalleryView {...phase3Props(view)} />
        ) : view.type === 'chart' ? (
          <ChartView {...phase3Props(view)} />
        ) : view.type === 'form' ? (
          <FormView {...phase3Props(view)} />
        ) : (
          <TableView
            database={database}
            view={view}
            rows={visibleRows}
            ctx={ctx}
            editable={editable}
            workspaceId={workspaceId}
            onOpenRow={openRow}
            onNewRow={() => void newRow()}
            onDeleteRows={(ids) => void deleteRows(ids)}
          />
        )}
      </div>

      {/* --- Popovers ------------------------------------------------------- */}
      {view && (
        <>
          <Popover open={!!filterAnchor} anchor={filterAnchor} onClose={() => setFilterAnchor(null)} align="end">
            <FilterEditor
              filter={view.filter}
              schema={querySchema}
              order={database.propertyOrder}
              readOnly={!editable}
              onChange={(filter) => void updateView(view.id, { filter }).catch((err) => toast.error(err))}
            />
          </Popover>
          <Popover open={!!sortAnchor} anchor={sortAnchor} onClose={() => setSortAnchor(null)} align="end">
            <SortEditor
              sorts={view.sorts}
              schema={querySchema}
              order={database.propertyOrder}
              readOnly={!editable}
              onChange={(sorts) => void updateView(view.id, { sorts }).catch((err) => toast.error(err))}
            />
          </Popover>
          <Popover open={!!groupAnchor} anchor={groupAnchor} onClose={() => setGroupAnchor(null)} align="end" width={240}>
            <MenuLabel>Group board by</MenuLabel>
            {database.propertyOrder
              .map((id) => database.properties[id])
              .filter((p): p is PropertyDef => !!p && isGroupable(p))
              .map((p) => (
                <MenuItem
                  key={p.id}
                  active={groupProp?.id === p.id}
                  disabled={!editable}
                  onClick={() => {
                    setGroupAnchor(null);
                    void updateView(view.id, { groupBy: { propertyId: p.id, hideEmpty: view.groupBy?.hideEmpty ?? false } });
                  }}
                >
                  <span className="flex items-center gap-2">
                    <PropertyTypeIcon type={p.type} /> {p.name}
                  </span>
                </MenuItem>
              ))}
            {groupProp && (
              <>
                <MenuSeparator />
                <label className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-3">
                  <input
                    type="checkbox"
                    disabled={!editable}
                    checked={!!view.groupBy?.hideEmpty}
                    onChange={(e) => void updateView(view.id, { groupBy: { propertyId: groupProp.id, hideEmpty: e.target.checked } })}
                  />
                  Hide empty groups
                </label>
              </>
            )}
          </Popover>
          <Popover open={!!settingsAnchor} anchor={settingsAnchor} onClose={() => setSettingsAnchor(null)} align="end" width={280}>
            <ViewSettings database={database} view={view} schema={querySchema} editable={editable} />
          </Popover>
          <Popover open={!!propsAnchor} anchor={propsAnchor} onClose={() => setPropsAnchor(null)} align="end" width={260}>
            <MenuLabel>Shown in this view</MenuLabel>
            {database.propertyOrder
              .map((id) => database.properties[id])
              .filter((p): p is PropertyDef => !!p && p.type !== 'title')
              .map((p) => {
                const shown = view.visibleProperties.includes(p.id);
                return (
                  <MenuItem
                    key={p.id}
                    icon={shown ? Eye : EyeOff}
                    disabled={!editable}
                    onClick={() =>
                      void updateView(view.id, {
                        visibleProperties: shown ? view.visibleProperties.filter((id) => id !== p.id) : [...view.visibleProperties, p.id],
                      })
                    }
                  >
                    <span className={shown ? 'text-fg' : 'text-fg-subtle'}>{p.name}</span>
                  </MenuItem>
                );
              })}
          </Popover>
          <Popover open={!!moreAnchor} anchor={moreAnchor} onClose={() => setMoreAnchor(null)} align="end" width={240}>
            <MenuLabel>Open rows in</MenuLabel>
            {(
              [
                ['side_peek', 'Side peek', PanelRight],
                ['center_peek', 'Centre peek', Square],
                ['full_page', 'Full page', Table2],
              ] as const
            ).map(([mode, label, Icon]) => (
              <MenuItem
                key={mode}
                icon={Icon}
                active={(view.openPagesIn || 'side_peek') === mode}
                disabled={!editable}
                onClick={() => {
                  setMoreAnchor(null);
                  void updateView(view.id, { openPagesIn: mode });
                }}
              >
                {label}
              </MenuItem>
            ))}
            {editable && (
              <>
                <MenuSeparator />
                <MenuLabel>Work management</MenuLabel>
                <WorkItemSettings database={database} editable={editable} onDone={() => setMoreAnchor(null)} />
              </>
            )}
            <MenuSeparator />
            <SheetsExportSettings viewId={view.id} editable={editable} />
            <MenuItem icon={Download} onClick={exportCsv}>
              Export view as CSV
            </MenuItem>
            {editable && <AiGenerateRowsMenuItem databaseId={databaseId} containerPageId={container?.id} onDone={() => setMoreAnchor(null)} />}
            {editable && (
              <MenuItem
                icon={Upload}
                onClick={() => {
                  setMoreAnchor(null);
                  fileRef.current?.click();
                }}
              >
                Import CSV…
              </MenuItem>
            )}
          </Popover>
        </>
      )}

      <Popover open={!!addViewAnchor} anchor={addViewAnchor} onClose={() => setAddViewAnchor(null)} width={200}>
        <MenuLabel>Add a view</MenuLabel>
        {VIEW_TYPES.map((t) => (
          <MenuItem key={t} icon={VIEW_ICON[t]} onClick={() => void addView(t)}>
            {VIEW_LABEL[t]}
          </MenuItem>
        ))}
      </Popover>

      {tabMenu && <ViewTabMenu view={tabMenu.view} anchor={tabMenu.anchor} database={database} views={sortedViews} uid={uid} onClose={() => setTabMenu(null)} onSelect={setViewId} />}

      <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => void onImport(e.target.files?.[0])} />

      {peekId && view && (
        <RowPeek
          rowId={peekId}
          database={database}
          ctx={ctx}
          editable={editable}
          mode={view.openPagesIn === 'center_peek' ? 'center_peek' : 'side_peek'}
          onClose={() => setPeekId(null)}
          onStep={stepPeek}
        />
      )}
    </div>
  );
}

/** Pre-fill values for a new row from top-level "is" / "contains" conditions of the view's filter. */
function prefillFromFilter(view: View | null): Record<string, PropertyValue> {
  const out: Record<string, PropertyValue> = {};
  if (!view?.filter || view.filter.conjunction !== 'and') return out;
  for (const c of view.filter.children) {
    if (c.kind !== 'condition' || c.value == null || c.value === '') continue;
    if (c.operator === 'is' || c.operator === 'eq') out[c.propertyId] = c.value as PropertyValue;
    else if (c.operator === 'contains' && Array.isArray(c.value)) out[c.propertyId] = c.value as PropertyValue;
    else if (c.operator === 'is_checked') out[c.propertyId] = true;
  }
  return out;
}

function ToolbarButton({
  icon: Icon,
  label,
  count,
  iconOnly,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  count?: number;
  iconOnly?: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const active = !!count;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={iconOnly ? label : undefined}
      className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] ${active ? 'text-accent hover:bg-accent-soft' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
    >
      <Icon className="h-3.5 w-3.5" />
      {!iconOnly && <span className="hidden sm:inline">{label}</span>}
      {active && <span className="text-[11px]">{count}</span>}
    </button>
  );
}

function ViewTabMenu({
  view,
  anchor,
  database,
  views,
  uid,
  onClose,
  onSelect,
}: {
  view: View;
  anchor: HTMLElement;
  database: Database;
  views: View[];
  uid: string;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const [name, setName] = useState(view.name);
  const rename = () => {
    const n = name.trim().slice(0, 100);
    if (n && n !== view.name) void updateView(view.id, { name: n }).catch((err) => toast.error(err));
  };
  return (
    <Popover
      open
      anchor={anchor}
      onClose={() => {
        rename();
        onClose();
      }}
      width={240}
    >
      <div className="p-1">
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              rename();
              onClose();
            }
          }}
          aria-label="View name"
          className="input h-8"
        />
      </div>
      <MenuLabel>Layout</MenuLabel>
      {VIEW_TYPES.map((t) => (
        <MenuItem
          key={t}
          icon={VIEW_ICON[t]}
          active={view.type === t}
          onClick={() => {
            const patch: Partial<View> = { type: t, ...layoutDefaults(database, view, t) };
            if (t === 'board' && !view.groupBy) {
              const g = database.propertyOrder.map((id) => database.properties[id]).find((p) => p && (p.type === 'status' || p.type === 'select'));
              if (g) patch.groupBy = { propertyId: g.id, hideEmpty: false };
            }
            void updateView(view.id, patch);
          }}
        >
          {VIEW_LABEL[t]}
        </MenuItem>
      ))}
      <MenuSeparator />
      <MenuItem icon={Pencil} onClick={() => (document.querySelector<HTMLInputElement>('[aria-label="View name"]')?.focus())}>
        Rename
      </MenuItem>
      <MenuItem
        icon={Copy}
        onClick={async () => {
          onClose();
          const i = views.findIndex((v) => v.id === view.id);
          const now = new Date().toISOString();
          const copy: View = {
            ...view,
            id: newId(),
            name: `${view.name} (copy)`,
            // A copied form starts unpublished: only the server issues public links (rules).
            ...(view.form ? { form: { ...view.form, isPublic: false, publicToken: null } } : {}),
            sortKey: views[i + 1] ? keyBefore(views[i + 1].sortKey) : keyAfter(view.sortKey),
            createdAt: now,
            createdBy: uid,
            updatedAt: now,
            updatedBy: uid,
          };
          // keyBefore(next) may sort before `view` itself; keep it simple and append if so.
          if (copy.sortKey <= view.sortKey) copy.sortKey = keyAfter(views.at(-1)?.sortKey ?? view.sortKey);
          try {
            await saveView(copy);
            onSelect(copy.id);
          } catch (err) {
            toast.error(err, 'Could not duplicate the view.');
          }
        }}
      >
        Duplicate view
      </MenuItem>
      <MenuItem
        icon={Trash2}
        danger
        disabled={views.length <= 1}
        onClick={() => {
          onClose();
          if (!window.confirm(`Delete the “${view.name}” view? Rows are not affected.`)) return;
          void deleteView(view.id).catch((err) => toast.error(err, 'Could not delete the view.'));
        }}
      >
        Delete view
      </MenuItem>
    </Popover>
  );
}

