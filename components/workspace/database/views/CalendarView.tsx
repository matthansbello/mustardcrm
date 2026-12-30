'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarX2, ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { MenuLabel, Popover } from '@/components/workspace/ui/Popover';
import { setRowProperty, updateView } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import { getRowValue, hasTime, safeTimeZone, todayIn, toInstant } from '@/lib/workspace/shared/query';
import type { CalendarViewConfig, RowRecord } from '@/lib/workspace/shared/types';
import {
  addMonths,
  hiddenCounts,
  isWeekend,
  layoutWeek,
  longDayLabel,
  monthLabel,
  monthOf,
  monthWeeks,
  visibleDays,
  weekdayLabel,
  weekOf,
  weekRangeLabel,
  type CalendarItem,
} from '@/lib/workspace/shared/views/calendar';
import { resolveCalendarConfig } from '@/lib/workspace/shared/views/config';
import { addDays, daysBetween, editSpan, spanOf, toDateValue, type DateSpan, type SpanEdit } from '@/lib/workspace/shared/views/dates';
import { EmptyViewState, RowTitle, Segmented, visibleProps, type ViewProps } from './shared';
import { PropertyValueView } from '../cells';

const MONTH_LANES = 3;
const LANE_GAP = 2;

type DragKind = 'move' | 'resize-end' | 'schedule';
interface DragState {
  rowId: string;
  kind: DragKind;
  originDay: string | null;
  overDay: string | null;
  startX: number;
  startY: number;
  active: boolean;
}

/** The calendar day under a point (cards sit above day cells, so look through the stack). */
function dayUnder(x: number, y: number): string | null {
  for (const el of document.elementsFromPoint(x, y)) {
    const day = (el as HTMLElement).closest<HTMLElement>('[data-cal-day]')?.dataset.calDay;
    if (day) return day;
  }
  return null;
}

const timeFormatters = new Map<string, Intl.DateTimeFormat>();
function timeLabel(value: string, tz: string): string | null {
  if (!hasTime(value)) return null;
  const ms = toInstant(value, tz);
  if (ms === null) return null;
  const zone = safeTimeZone(tz);
  let f = timeFormatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: zone });
    timeFormatters.set(zone, f);
  }
  return f.format(new Date(ms));
}

/**
 * Calendar view (§8.1): month and week grids, multi-day cards spanning days, drag a card to
 * reschedule (time of day and range length kept), drag its end edge to change the range,
 * click a day to add a row on it, a "No date" list, and keyboard navigation.
 */
export function CalendarView({ database, view, schema, rows, pagesById, ctx, editable, onOpenRow, onNewRow }: ViewProps) {
  const cfg = useMemo(() => resolveCalendarConfig(database, view, schema), [database, view, schema]);
  const tz = ctx.timezone;
  const today = todayIn(ctx);
  const [anchor, setAnchor] = useState(today);
  // Mode / weekends save to the view for editors; viewers can still switch locally.
  const [local, setLocal] = useState<Partial<CalendarViewConfig>>({});
  const mode = local.mode ?? cfg.mode;
  const showWeekends = local.showWeekends ?? cfg.showWeekends;
  const [showNoDate, setShowNoDate] = useState(false);
  const [moreAnchor, setMoreAnchor] = useState<{ day: string; el: HTMLElement } | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClick = useRef(false);
  const [focusDay, setFocusDay] = useState<string | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const dateProp = cfg.datePropertyId ? schema[cfg.datePropertyId] : undefined;
  const writable = editable && database.properties[cfg.datePropertyId]?.type === 'date';
  const shownProps = useMemo(() => visibleProps(database, view).filter((p) => p.id !== cfg.datePropertyId).slice(0, 2), [database, view, cfg.datePropertyId]);

  const saveCfg = (patch: Partial<CalendarViewConfig>) => {
    setLocal((l) => ({ ...l, ...patch }));
    if (editable) void updateView(view.id, { calendar: { ...cfg, ...patch } }).catch((err) => toast.error(err));
  };

  const spans = useMemo(() => {
    const m = new Map<string, DateSpan>();
    if (!dateProp) return m;
    for (const r of rows) {
      const s = spanOf(getRowValue(r, dateProp), tz);
      if (s) m.set(r.id, s);
    }
    return m;
  }, [rows, dateProp, tz]);
  const rowsById = useMemo(() => new Map(rows.map((r) => [r.id, r] as const)), [rows]);
  const noDate = useMemo(() => rows.filter((r) => !spans.has(r.id)), [rows, spans]);

  /** The edit a drag would make, from its origin to the day under the pointer. */
  const dragEdit = (d: DragState): SpanEdit | null => {
    if (!d.overDay) return null;
    if (d.kind === 'resize-end') return { kind: 'resize-end', toDay: d.overDay };
    if (d.kind === 'move' && d.originDay) return { kind: 'move', deltaDays: daysBetween(d.originDay, d.overDay) };
    return null;
  };

  // Calendar items, with the dragged one previewed at its drop position.
  const items: CalendarItem[] = useMemo(() => {
    const out: CalendarItem[] = [];
    for (const r of rows) {
      let s = spans.get(r.id);
      if (drag?.active && drag.rowId === r.id) {
        if (drag.kind === 'schedule' && drag.overDay) s = { start: drag.overDay, end: null, startDay: drag.overDay, endDay: drag.overDay };
        else if (s) {
          const edit = dragEdit(drag);
          if (edit) {
            const next = editSpan(s, edit, tz);
            s = spanOf({ start: next.start, end: next.end }, tz) ?? s;
          }
        }
      }
      if (s) out.push({ id: r.id, startDay: s.startDay, endDay: s.endDay });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dragEdit only reads `drag`
  }, [rows, spans, drag, tz]);

  const commit = useCallback(
    async (d: DragState) => {
      const row = rowsById.get(d.rowId);
      if (!row || !d.overDay) return;
      const propId = cfg.datePropertyId;
      try {
        if (d.kind === 'schedule') {
          await setRowProperty(row.id, propId, toDateValue(row.properties[propId], { start: d.overDay, end: null }));
          return;
        }
        const span = spans.get(row.id);
        const edit = dragEdit(d);
        if (!span || !edit) return;
        if (edit.kind === 'move' && edit.deltaDays === 0) return;
        const next = editSpan(span, edit, tz);
        if (next.start === span.start && next.end === span.end) return;
        await setRowProperty(row.id, propId, toDateValue(row.properties[propId], next));
      } catch (err) {
        toast.error(err, 'Could not reschedule that row.');
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dragEdit is pure over its argument
    [rowsById, spans, cfg.datePropertyId, tz]
  );

  // Pointer drag: window listeners so the drag survives cards re-rendering in other weeks.
  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const moved = Math.abs(e.clientX - d.startX) + Math.abs(e.clientY - d.startY) > 4;
      const next = { ...d, active: d.active || moved, overDay: dayUnder(e.clientX, e.clientY) };
      dragRef.current = next;
      setDrag(next);
    };
    const onUp = () => {
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (d?.active) {
        suppressClick.current = true;
        setTimeout(() => (suppressClick.current = false), 0);
        void commit(d);
      }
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
  }, [!!drag, commit]);

  const startDrag = (e: React.PointerEvent, rowId: string, kind: DragKind) => {
    if (!writable || e.button !== 0) return;
    e.stopPropagation();
    const d: DragState = { rowId, kind, originDay: dayUnder(e.clientX, e.clientY), overDay: null, startX: e.clientX, startY: e.clientY, active: false };
    dragRef.current = d;
    setDrag(d);
  };

  const keyboardEdit = (row: RowRecord, e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpenRow(row.id);
      return;
    }
    if (!writable || !e.altKey) return;
    const span = spans.get(row.id);
    if (!span) return;
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -7 : e.key === 'ArrowDown' ? 7 : 0;
    if (!step) return;
    e.preventDefault();
    const edit: SpanEdit = e.shiftKey ? { kind: 'resize-end', toDay: addDays(span.endDay, step) } : { kind: 'move', deltaDays: step };
    const next = editSpan(span, edit, tz);
    void setRowProperty(row.id, cfg.datePropertyId, toDateValue(row.properties[cfg.datePropertyId], next)).catch((err) => toast.error(err, 'Could not reschedule that row.'));
  };

  // Navigation.
  const { year, month } = monthOf(anchor);
  const go = (delta: number) => {
    if (mode === 'month') {
      const m = addMonths(year, month, delta);
      setAnchor(`${m.year}-${String(m.month).padStart(2, '0')}-01`);
    } else setAnchor(addDays(anchor, 7 * delta));
  };
  const weeks = mode === 'month' ? monthWeeks(year, month) : [weekOf(anchor)];
  const allVisible = weeks.flatMap((w) => visibleDays(w, showWeekends));

  // Keep keyboard focus on a day after the grid re-renders (e.g. moving into next month).
  useEffect(() => {
    if (!focusDay) return;
    const btn = gridRef.current?.querySelector<HTMLElement>(`[data-day-btn="${focusDay}"]`);
    if (btn) {
      btn.focus();
      setFocusDay(null);
    }
  }, [focusDay, anchor, mode]);

  const onDayKey = (day: string, e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -7 : e.key === 'ArrowDown' ? 7 : 0;
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault();
      go(e.key === 'PageUp' ? -1 : 1);
      return;
    }
    if (!step) return;
    e.preventDefault();
    let target = addDays(day, step);
    if (!showWeekends) while (isWeekend(target)) target = addDays(target, step > 0 ? 1 : -1);
    if (!allVisible.includes(target)) setAnchor(mode === 'month' ? `${target.slice(0, 7)}-01` : target);
    setFocusDay(target);
  };

  const addOn = (day: string) => {
    if (!writable) return;
    onNewRow({ [cfg.datePropertyId]: { start: day, end: null } });
  };

  if (!dateProp) {
    return <EmptyViewState>Calendars place rows on a date. Add a Date property to this database, then choose it in the view’s settings.</EmptyViewState>;
  }

  const laneH = mode === 'week' ? 22 + shownProps.length * 18 : 22;
  const headerH = 28;
  const title = mode === 'month' ? monthLabel(year, month) : weekRangeLabel(weekOf(anchor));

  return (
    <div className={drag?.active ? 'select-none' : ''}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="min-w-[9rem] font-display text-base font-semibold text-fg" aria-live="polite">
          {title}
        </h3>
        <div className="flex items-center gap-0.5">
          <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={mode === 'month' ? 'Previous month' : 'Previous week'} onClick={() => go(-1)}>
            <ChevronLeft className="h-4 w-4" />
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAnchor(today)}>
            Today
          </button>
          <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label={mode === 'month' ? 'Next month' : 'Next week'} onClick={() => go(1)}>
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-[12px] text-fg-muted">
            <input type="checkbox" checked={showWeekends} onChange={(e) => saveCfg({ showWeekends: e.target.checked })} />
            Weekends
          </label>
          <Segmented
            label="Calendar range"
            value={mode}
            onChange={(m) => saveCfg({ mode: m })}
            options={[
              { value: 'month', label: 'Month' },
              { value: 'week', label: 'Week' },
            ]}
          />
          <button type="button" className={`btn btn-sm ${showNoDate ? 'btn-secondary' : 'btn-ghost'}`} aria-pressed={showNoDate} onClick={() => setShowNoDate((v) => !v)}>
            <CalendarX2 className="h-3.5 w-3.5" /> No date <span className="text-fg-subtle">{noDate.length}</span>
          </button>
        </div>
      </div>

      <div className="flex gap-3">
        <div ref={gridRef} className="min-w-0 flex-1 overflow-hidden rounded-lg border border-line" role="grid" aria-label={`${title} calendar`}>
          {/* Weekday header */}
          <div role="row" className="grid border-b border-line bg-surface/60" style={{ gridTemplateColumns: `repeat(${visibleDays(weeks[0], showWeekends).length}, minmax(0, 1fr))` }}>
            {visibleDays(weeks[0], showWeekends).map((d) => (
              <div key={d} role="columnheader" className="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-fg-subtle">
                {mode === 'week' ? `${weekdayLabel(d)} ${Number(d.slice(8, 10))}` : weekdayLabel(d)}
              </div>
            ))}
          </div>

          {weeks.map((week) => {
            const days = visibleDays(week, showWeekends);
            const { segments, laneCount } = layoutWeek(days, items);
            const maxLanes = mode === 'month' ? MONTH_LANES : Math.max(laneCount, 1);
            const hidden = hiddenCounts(segments, days.length, maxLanes);
            const bodyH = mode === 'month' ? MONTH_LANES * (laneH + LANE_GAP) + 22 : Math.max(360, laneCount * (laneH + LANE_GAP) + 48);
            return (
              <div key={week[0]} role="row" className="relative border-b border-line last:border-b-0" style={{ height: headerH + bodyH }}>
                <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
                  {days.map((d, col) => {
                    const outside = mode === 'month' && d.slice(0, 7) !== anchor.slice(0, 7);
                    const isToday = d === today;
                    const isOver = drag?.active && drag.overDay === d;
                    return (
                      <div
                        key={d}
                        role="gridcell"
                        data-cal-day={d}
                        aria-label={longDayLabel(d)}
                        onClick={(e) => {
                          if (suppressClick.current || e.target !== e.currentTarget) return;
                          addOn(d);
                        }}
                        className={`group relative border-r border-line last:border-r-0 ${outside ? 'bg-canvas/60' : ''} ${isOver ? 'bg-accent-soft' : ''} ${writable ? 'cursor-pointer hover:bg-surface/50' : ''}`}
                      >
                        <div className="pointer-events-none flex h-7 items-center justify-between px-1.5">
                          <button
                            type="button"
                            data-day-btn={d}
                            tabIndex={d === (allVisible.includes(today) ? today : allVisible[0]) ? 0 : -1}
                            onKeyDown={(e) => onDayKey(d, e)}
                            onClick={(e) => {
                              e.stopPropagation();
                              addOn(d);
                            }}
                            aria-label={`${longDayLabel(d)}${isToday ? ' (today)' : ''}${writable ? '. Press Enter to add a row.' : ''}`}
                            aria-current={isToday ? 'date' : undefined}
                            className={`pointer-events-auto inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1 text-[12px] tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
                              isToday ? 'bg-accent font-semibold text-white' : outside ? 'text-fg-subtle' : 'text-fg-muted'
                            }`}
                          >
                            {Number(d.slice(8, 10)) === 1 && mode === 'month' ? `${monthLabel(Number(d.slice(0, 4)), Number(d.slice(5, 7))).slice(0, 3)} 1` : Number(d.slice(8, 10))}
                          </button>
                          {writable && (
                            <Plus aria-hidden className="h-3.5 w-3.5 text-fg-subtle opacity-0 group-hover:opacity-100" />
                          )}
                        </div>
                        {hidden[col] > 0 && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMoreAnchor({ day: d, el: e.currentTarget });
                            }}
                            className="absolute bottom-1 left-1.5 rounded px-1 text-[11px] text-fg-muted hover:bg-surface-3 hover:text-fg"
                          >
                            +{hidden[col]} more
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>

                {segments
                  .filter((s) => s.lane < maxLanes)
                  .map((s) => {
                    const row = rowsById.get(s.id);
                    if (!row) return null;
                    const span = spans.get(s.id);
                    const time = span ? timeLabel(span.start, tz) : null;
                    const isDragging = drag?.active && drag.rowId === s.id;
                    return (
                      <div
                        key={s.id}
                        role="button"
                        tabIndex={0}
                        aria-label={`${row.title || 'Untitled'}${span ? `, ${longDayLabel(span.startDay)}${span.endDay !== span.startDay ? ` to ${longDayLabel(span.endDay)}` : ''}` : ''}${writable ? '. Alt+arrows to move, Alt+Shift+arrows to change the end.' : ''}`}
                        onPointerDown={(e) => startDrag(e, s.id, 'move')}
                        onClick={() => {
                          if (!suppressClick.current) onOpenRow(s.id);
                        }}
                        onKeyDown={(e) => keyboardEdit(row, e)}
                        className={`absolute z-10 flex flex-col overflow-hidden border border-line-strong bg-surface-2 px-1.5 text-left text-[12px] text-fg shadow-sm outline-none hover:border-fg-subtle focus-visible:ring-2 focus-visible:ring-accent/60 ${
                          s.continuesBefore ? 'rounded-l-none border-l-0' : 'rounded-l-md'
                        } ${s.continuesAfter ? 'rounded-r-none border-r-0' : 'rounded-r-md'} ${isDragging ? 'border-accent ring-1 ring-accent/50' : ''} ${writable ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'}`}
                        style={{
                          top: headerH + s.lane * (laneH + LANE_GAP),
                          height: laneH,
                          left: `calc(${(s.startCol / days.length) * 100}% + 3px)`,
                          width: `calc(${((s.endCol - s.startCol + 1) / days.length) * 100}% - 6px)`,
                        }}
                      >
                        <span className="flex h-[22px] shrink-0 items-center gap-1.5">
                          {time && !s.continuesBefore && <span className="shrink-0 tabular-nums text-fg-subtle">{time}</span>}
                          <RowTitle row={row} page={pagesById.get(row.id)} className="font-medium" />
                        </span>
                        {mode === 'week' &&
                          shownProps.map((p) => (
                            <span key={p.id} className="flex h-[18px] min-w-0 items-center text-[11px] text-fg-muted">
                              <PropertyValueView row={row} prop={p} ctx={ctx} />
                            </span>
                          ))}
                        {writable && !s.continuesAfter && (
                          <span
                            aria-hidden
                            title="Drag to change the end date"
                            onPointerDown={(e) => startDrag(e, s.id, 'resize-end')}
                            className="absolute bottom-0 right-0 top-0 w-2 cursor-ew-resize hover:bg-accent/40"
                          />
                        )}
                      </div>
                    );
                  })}
              </div>
            );
          })}
        </div>

        {showNoDate && (
          <aside className="w-60 shrink-0 rounded-lg border border-line bg-surface/60 p-2" aria-label="Rows without a date">
            <p className="px-1 pb-1 text-[12px] font-medium text-fg-muted">No {dateProp.name}</p>
            {writable && noDate.length > 0 && <p className="px-1 pb-2 text-[11px] text-fg-subtle">Drag a row onto a day to schedule it.</p>}
            <ul className="space-y-1">
              {noDate.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onPointerDown={(e) => startDrag(e, r.id, 'schedule')}
                    onClick={() => {
                      if (!suppressClick.current) onOpenRow(r.id);
                    }}
                    className={`flex h-8 w-full items-center rounded-md border border-line bg-surface-2 px-2 text-left text-[12px] text-fg hover:border-line-strong ${drag?.active && drag.rowId === r.id ? 'opacity-50' : ''}`}
                  >
                    <RowTitle row={r} page={pagesById.get(r.id)} />
                  </button>
                </li>
              ))}
            </ul>
            {noDate.length === 0 && <p className="px-1 py-2 text-[12px] text-fg-subtle">Every row has a date.</p>}
          </aside>
        )}
      </div>

      {moreAnchor && (
        <Popover open anchor={moreAnchor.el} onClose={() => setMoreAnchor(null)} width={260}>
          <MenuLabel>{longDayLabel(moreAnchor.day)}</MenuLabel>
          {items
            .filter((it) => it.startDay <= moreAnchor.day && it.endDay >= moreAnchor.day)
            .map((it) => {
              const row = rowsById.get(it.id);
              return row ? (
                <button
                  key={it.id}
                  type="button"
                  onClick={() => {
                    setMoreAnchor(null);
                    onOpenRow(it.id);
                  }}
                  className="flex h-8 w-full items-center rounded-md px-2 text-left text-[13px] text-fg hover:bg-surface-3"
                >
                  <RowTitle row={row} page={pagesById.get(row.id)} />
                </button>
              ) : null;
            })}
        </Popover>
      )}
    </div>
  );
}
