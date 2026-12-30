'use client';

import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, Crosshair } from 'lucide-react';
import { setRowProperty, updateView } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import { asDateEnd, asStringArray, getRowValue, todayIn } from '@/lib/workspace/shared/query';
import type { RowRecord, TimelineViewConfig } from '@/lib/workspace/shared/types';
import { longDayLabel } from '@/lib/workspace/shared/views/calendar';
import { resolveTimelineConfig } from '@/lib/workspace/shared/views/config';
import { addDays, daysBetween, editSpan, spanOf, toDateValue, type DateSpan, type SpanEdit } from '@/lib/workspace/shared/views/dates';
import {
  arrowPath,
  barRect,
  dayAtOffset,
  dependencyEdges,
  dragDays,
  PX_PER_DAY,
  timelineHeader,
  timelineRange,
  type TimelineZoom,
} from '@/lib/workspace/shared/views/timeline';
import { PropertyValueView } from '../cells';
import { EmptyViewState, RowTitle, Segmented, type ViewProps } from './shared';

const ROW_H = 36;
const HEADER_H = 52;
const TITLE_W = 220;
const PROP_W = 120;

type DragKind = 'move' | 'resize-start' | 'resize-end';
interface DragState {
  rowId: string;
  kind: DragKind;
  startX: number;
  dx: number;
  active: boolean;
}

/**
 * Timeline (Gantt) view (§8.1): a row list beside a scrollable time grid, zoom levels, bars
 * from start to end that move and resize by dragging, unscheduled rows with a way to
 * schedule them, and optional dependency arrows from the "Blocked by" relation.
 */
export function TimelineView({ database, view, schema, rows, pagesById, ctx, editable, onOpenRow }: ViewProps) {
  const cfg = useMemo(() => resolveTimelineConfig(database, view, schema), [database, view, schema]);
  const tz = ctx.timezone;
  const today = todayIn(ctx);
  const [localZoom, setLocalZoom] = useState<TimelineZoom | null>(null);
  const zoom = localZoom ?? cfg.zoom;
  const px = PX_PER_DAY[zoom];
  const scrollRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClick = useRef(false);

  const startProp = cfg.startPropertyId ? schema[cfg.startPropertyId] : undefined;
  const endProp = cfg.endPropertyId ? schema[cfg.endPropertyId] : undefined;
  const writable =
    editable && database.properties[cfg.startPropertyId]?.type === 'date' && (!cfg.endPropertyId || database.properties[cfg.endPropertyId]?.type === 'date');
  const tableProps = useMemo(
    () => (cfg.tableProperties ?? []).map((id) => database.properties[id]).filter((p) => !!p && p.id !== database.titlePropertyId).slice(0, 4),
    [cfg.tableProperties, database]
  );
  const leftW = TITLE_W + tableProps.length * PROP_W;
  const deps = cfg.showDependencies ? database.dependencies : null;

  const saveCfg = (patch: Partial<TimelineViewConfig>) => {
    if (editable) void updateView(view.id, { timeline: { ...cfg, ...patch } }).catch((err) => toast.error(err));
  };

  const spans = useMemo(() => {
    const m = new Map<string, DateSpan>();
    if (!startProp) return m;
    for (const r of rows) {
      const s = endProp ? spanOf(getRowValue(r, startProp), tz, getRowValue(r, endProp)) : spanOf(getRowValue(r, startProp), tz);
      if (s) m.set(r.id, s);
    }
    return m;
  }, [rows, startProp, endProp, tz]);

  const scheduled = useMemo(() => rows.filter((r) => spans.has(r.id)), [rows, spans]);
  const unscheduled = useMemo(() => rows.filter((r) => !spans.has(r.id)), [rows, spans]);
  const range = useMemo(() => timelineRange([...spans.values()], today, zoom), [spans, today, zoom]);
  const header = useMemo(() => timelineHeader(range.start, range.end, zoom, px), [range, zoom, px]);
  const gridW = (daysBetween(range.start, range.end) + 1) * px;

  const editFor = (d: DragState, span: DateSpan): SpanEdit => {
    const delta = dragDays(d.dx, px);
    if (d.kind === 'move') return { kind: 'move', deltaDays: delta };
    if (d.kind === 'resize-start') return { kind: 'resize-start', toDay: addDays(span.startDay, delta) };
    return { kind: 'resize-end', toDay: addDays(span.endDay, delta) };
  };

  /** Write an edited span back to the start (and end) property. */
  const writeSpan = useCallback(
    async (row: RowRecord, span: DateSpan, next: { start: string; end: string | null }) => {
      const startId = cfg.startPropertyId;
      try {
        if (!cfg.endPropertyId) {
          await setRowProperty(row.id, startId, toDateValue(row.properties[startId], next));
          return;
        }
        const origStart = row.properties[startId];
        await setRowProperty(row.id, startId, toDateValue(origStart, { start: next.start, end: asDateEnd(origStart) }));
        const endId = cfg.endPropertyId;
        if (next.end) await setRowProperty(row.id, endId, toDateValue(row.properties[endId], { start: next.end, end: null }));
        else if (span.end) await setRowProperty(row.id, endId, undefined);
      } catch (err) {
        toast.error(err, 'Could not reschedule that row.');
      }
    },
    [cfg.startPropertyId, cfg.endPropertyId]
  );

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dx = e.clientX - d.startX;
      const next = { ...d, dx, active: d.active || Math.abs(dx) > 3 };
      dragRef.current = next;
      setDrag(next);
    };
    const onUp = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!d?.active) return;
      suppressClick.current = true;
      setTimeout(() => (suppressClick.current = false), 0);
      const row = rows.find((r) => r.id === d.rowId);
      const span = spans.get(d.rowId);
      if (!row || !span) return;
      const next = editSpan(span, editFor(d, span), tz);
      if (next.start !== span.start || next.end !== span.end) void writeSpan(row, span, next);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dragRef.current = null;
        setDrag(null);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('keydown', onKey);
    };
    // Re-subscribe only when a drag starts or ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!drag, rows, spans, writeSpan, tz, px]);

  const startDrag = (e: React.PointerEvent, rowId: string, kind: DragKind) => {
    if (!writable || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const d: DragState = { rowId, kind, startX: e.clientX, dx: 0, active: false };
    dragRef.current = d;
    setDrag(d);
  };

  /** The span to draw for a row (previewing an active drag). */
  const drawnSpan = (rowId: string): DateSpan | null => {
    const span = spans.get(rowId);
    if (!span) return null;
    if (!drag?.active || drag.rowId !== rowId) return span;
    const next = editSpan(span, editFor(drag, span), tz);
    return spanOf({ start: next.start, end: next.end }, tz) ?? span;
  };

  const scrollToToday = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const x = leftW + daysBetween(range.start, today) * px;
    el.scrollLeft = Math.max(0, x - leftW - (el.clientWidth - leftW) / 3);
  }, [leftW, range.start, today, px]);

  // Start on today, and keep it in view when the zoom changes.
  useLayoutEffect(() => {
    scrollToToday();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  const schedule = (row: RowRecord, day: string) => {
    if (!writable) return;
    void setRowProperty(row.id, cfg.startPropertyId, toDateValue(row.properties[cfg.startPropertyId], { start: day, end: null })).catch((err) =>
      toast.error(err, 'Could not schedule that row.')
    );
  };

  const keyboardEdit = (row: RowRecord, e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpenRow(row.id);
      return;
    }
    if (!writable || !e.altKey) return;
    const span = spans.get(row.id);
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (!span || !step) return;
    e.preventDefault();
    const edit: SpanEdit = e.shiftKey ? { kind: 'resize-end', toDay: addDays(span.endDay, step) } : { kind: 'move', deltaDays: step };
    void writeSpan(row, span, editSpan(span, edit, tz));
  };

  if (!startProp) {
    return <EmptyViewState>Timelines draw rows between dates. Add a Date property to this database, then choose it in the view’s settings.</EmptyViewState>;
  }

  // Row positions for bars and arrows.
  const yOf = new Map(scheduled.map((r, i) => [r.id, i * ROW_H + ROW_H / 2] as const));
  const edges = deps
    ? dependencyEdges(
        scheduled.map((r) => ({ id: r.id, blockedBy: asStringArray(r.properties[deps.blockedByPropertyId]) })),
        new Set(scheduled.map((r) => r.id))
      )
    : [];
  const todayX = daysBetween(range.start, today) * px;
  const minorLines = header.minor;

  const renderLeft = (row: RowRecord, extra?: React.ReactNode) => (
    <div className="sticky left-0 z-10 flex h-full shrink-0 items-center border-r border-line bg-canvas" style={{ width: leftW }}>
      <button type="button" onClick={() => onOpenRow(row.id)} className="flex h-full min-w-0 items-center gap-2 px-2 text-left text-[13px] text-fg hover:bg-surface/70" style={{ width: TITLE_W }}>
        <RowTitle row={row} page={pagesById.get(row.id)} className="flex-1" />
        {extra}
      </button>
      {tableProps.map((p) => (
        <div key={p.id} className="flex h-full min-w-0 items-center border-l border-line px-2 text-[12px] text-fg-muted" style={{ width: PROP_W }}>
          <PropertyValueView row={row} prop={p} ctx={ctx} />
        </div>
      ))}
    </div>
  );

  return (
    <div className={drag?.active ? 'select-none' : ''}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Segmented
          label="Timeline zoom"
          value={zoom}
          onChange={(z) => {
            setLocalZoom(z);
            saveCfg({ zoom: z });
          }}
          options={[
            { value: 'day', label: 'Day' },
            { value: 'week', label: 'Week' },
            { value: 'month', label: 'Month' },
            { value: 'quarter', label: 'Quarter' },
          ]}
        />
        <button type="button" className="btn btn-secondary btn-sm" onClick={scrollToToday}>
          <Crosshair className="h-3.5 w-3.5" /> Today
        </button>
        {database.dependencies && (
          <label className="flex items-center gap-1.5 text-[12px] text-fg-muted">
            <input type="checkbox" disabled={!editable} checked={cfg.showDependencies} onChange={(e) => saveCfg({ showDependencies: e.target.checked })} />
            Dependencies
          </label>
        )}
        {writable && <span className="ml-auto hidden text-[11px] text-fg-subtle md:inline">Drag bars to move them, or their edges to change dates.</span>}
      </div>

      <div ref={scrollRef} className="relative max-h-[70vh] overflow-auto rounded-lg border border-line" role="region" aria-label="Timeline" tabIndex={0}>
        <div style={{ width: leftW + gridW }} className="relative">
          {/* Header */}
          <div className="sticky top-0 z-20 flex border-b border-line bg-surface" style={{ height: HEADER_H }}>
            <div className="sticky left-0 z-30 flex shrink-0 items-end border-r border-line bg-surface" style={{ width: leftW }}>
              <div className="flex h-7 items-center px-2 text-[12px] font-medium text-fg-muted" style={{ width: TITLE_W }}>
                {database.properties[database.titlePropertyId]?.name || 'Name'}
              </div>
              {tableProps.map((p) => (
                <div key={p.id} className="flex h-7 items-center truncate border-l border-line px-2 text-[12px] font-medium text-fg-muted" style={{ width: PROP_W }}>
                  {p.name}
                </div>
              ))}
            </div>
            <div className="relative shrink-0" style={{ width: gridW }} aria-hidden>
              {header.major.map((c) => (
                <div key={c.key} className="absolute top-0 flex h-6 items-center truncate border-l border-line px-2 text-[12px] font-medium text-fg" style={{ left: c.left, width: c.width }}>
                  {c.label}
                </div>
              ))}
              {header.minor.map((c) => (
                <div
                  key={c.key}
                  className={`absolute bottom-0 flex h-6 items-center justify-center truncate border-l border-t border-line text-[11px] ${c.key === today ? 'font-semibold text-accent-fg' : 'text-fg-subtle'}`}
                  style={{ left: c.left, width: c.width }}
                >
                  {c.width >= 18 ? c.label : ''}
                </div>
              ))}
            </div>
          </div>

          {/* Grid lines + today marker behind the rows */}
          <div className="pointer-events-none absolute bottom-0 z-0" style={{ left: leftW, top: HEADER_H, width: gridW }} aria-hidden>
            {minorLines.map((c) => (
              <div key={c.key} className="absolute bottom-0 top-0 border-l border-line/60" style={{ left: c.left }} />
            ))}
            {todayX >= 0 && todayX <= gridW && <div className="absolute bottom-0 top-0 w-px bg-accent" style={{ left: todayX + px / 2 }} />}
          </div>

          {/* Scheduled rows */}
          <div className="relative">
            {scheduled.map((row) => {
              const span = drawnSpan(row.id)!;
              const rect = barRect(span.startDay, span.endDay, range.start, px);
              const isDragging = drag?.active && drag.rowId === row.id;
              const label = `${row.title || 'Untitled'}: ${longDayLabel(span.startDay)}${span.endDay !== span.startDay ? ` to ${longDayLabel(span.endDay)}` : ''}`;
              return (
                <div key={row.id} className="flex border-b border-line/60" style={{ height: ROW_H }}>
                  {renderLeft(row)}
                  <div className="relative z-[1] shrink-0" style={{ width: gridW }}>
                    <div
                      role="button"
                      tabIndex={0}
                      aria-label={`${label}${writable ? '. Alt+arrows to move, Alt+Shift+arrows to change the end.' : ''}`}
                      title={label}
                      onPointerDown={(e) => startDrag(e, row.id, 'move')}
                      onClick={() => {
                        if (!suppressClick.current) onOpenRow(row.id);
                      }}
                      onKeyDown={(e) => keyboardEdit(row, e)}
                      className={`group absolute top-1.5 flex h-6 items-center rounded-md border px-2 text-[12px] text-fg outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
                        isDragging ? 'border-accent bg-accent/30' : 'border-accent/40 bg-accent/20 hover:border-accent/70'
                      } ${writable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
                      style={{ left: rect.left + 1, width: Math.max(rect.width - 2, 6) }}
                    >
                      <span className={`truncate ${rect.width < 80 ? 'absolute left-full ml-2 whitespace-nowrap text-fg-muted' : ''}`}>{row.title || 'Untitled'}</span>
                      {writable && (
                        <>
                          <span
                            aria-hidden
                            title="Drag to change the start date"
                            onPointerDown={(e) => startDrag(e, row.id, 'resize-start')}
                            className="absolute bottom-0 left-0 top-0 w-2 cursor-ew-resize rounded-l-md group-hover:bg-accent/50"
                          />
                          <span
                            aria-hidden
                            title="Drag to change the end date"
                            onPointerDown={(e) => startDrag(e, row.id, 'resize-end')}
                            className="absolute bottom-0 right-0 top-0 w-2 cursor-ew-resize rounded-r-md group-hover:bg-accent/50"
                          />
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {edges.length > 0 && (
              <svg className="pointer-events-none absolute top-0 z-[2]" style={{ left: leftW }} width={gridW} height={scheduled.length * ROW_H} aria-hidden>
                <defs>
                  <marker id={`ws-arrow-${view.id}`} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto">
                    <path d="M0,0 L8,4 L0,8 z" fill="#969dae" />
                  </marker>
                </defs>
                {edges.map((edge) => {
                  const a = drawnSpan(edge.from);
                  const b = drawnSpan(edge.to);
                  const ya = yOf.get(edge.from);
                  const yb = yOf.get(edge.to);
                  if (!a || !b || ya === undefined || yb === undefined) return null;
                  const ra = barRect(a.startDay, a.endDay, range.start, px);
                  const rb = barRect(b.startDay, b.endDay, range.start, px);
                  return (
                    <path
                      key={`${edge.from}-${edge.to}`}
                      d={arrowPath(ra.left + ra.width, ya, rb.left, yb)}
                      fill="none"
                      stroke="#969dae"
                      strokeWidth={1.5}
                      markerEnd={`url(#ws-arrow-${view.id})`}
                    />
                  );
                })}
              </svg>
            )}
          </div>

          {scheduled.length === 0 && (
            <div className="flex border-b border-line/60" style={{ height: ROW_H * 2 }}>
              <div className="sticky left-0 flex items-center px-3 text-[13px] text-fg-subtle">No rows with a {startProp.name} in this view.</div>
            </div>
          )}

          {/* Unscheduled rows */}
          {unscheduled.length > 0 && (
            <>
              <div className="sticky left-0 z-10 flex h-8 items-center gap-2 border-b border-line bg-surface/80 px-2 text-[12px] font-medium text-fg-muted" style={{ width: leftW }}>
                No {startProp.name} <span className="font-normal text-fg-subtle">{unscheduled.length}</span>
              </div>
              {unscheduled.map((row) => (
                <div key={row.id} className="flex border-b border-line/60" style={{ height: ROW_H }}>
                  {renderLeft(
                    row,
                    writable ? (
                      <span
                        role="button"
                        tabIndex={0}
                        aria-label={`Schedule ${row.title || 'Untitled'} for today`}
                        title="Schedule for today"
                        onClick={(e) => {
                          e.stopPropagation();
                          schedule(row, today);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            e.stopPropagation();
                            schedule(row, today);
                          }
                        }}
                        className="btn btn-ghost btn-icon btn-sm shrink-0"
                      >
                        <CalendarPlus className="h-3.5 w-3.5" />
                      </span>
                    ) : undefined
                  )}
                  <div
                    className={`relative z-[1] shrink-0 ${writable ? 'cursor-copy hover:bg-surface/40' : ''}`}
                    style={{ width: gridW }}
                    title={writable ? 'Click to schedule on this day' : undefined}
                    onClick={(e) => {
                      if (!writable) return;
                      const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
                      schedule(row, dayAtOffset(x, range.start, px));
                    }}
                  />
                </div>
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
