'use client';

import React, { useId } from 'react';
import { MenuLabel, MenuSeparator } from '@/components/workspace/ui/Popover';
import { updateView } from '@/lib/workspace/client/hooks';
import { toast } from '@/lib/workspace/client/toast';
import type { Schema } from '@/lib/workspace/shared/query';
import type { ChartAggregation, Database, DatabaseView, PropertyDef } from '@/lib/workspace/shared/types';
import { DATE_BUCKETS, isDateProp } from '@/lib/workspace/shared/views/chart';
import {
  chartGroupProps,
  chartXProps,
  dateProps,
  numberProps,
  orderedProps,
  resolveCalendarConfig,
  resolveChartConfig,
  resolveGalleryConfig,
  resolveTimelineConfig,
} from '@/lib/workspace/shared/views/config';

/** View types with a settings popover. */
export const VIEW_TYPES_WITH_SETTINGS = new Set<DatabaseView['type']>(['calendar', 'timeline', 'gallery', 'chart']);

function Field({ label, children }: { label: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div className="px-2 py-1">
      <label htmlFor={id} className="mb-1 block text-[11px] font-medium text-fg-subtle">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

function Select({ id, value, onChange, disabled, children }: { id: string; value: string; onChange: (v: string) => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="input h-8 py-0 text-[13px]">
      {children}
    </select>
  );
}

function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-3">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

const propOptions = (props: PropertyDef[]) =>
  props.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  ));

/** Body of the per-view settings popover for calendar / timeline / gallery / chart views. */
export function ViewSettings({ database, view, schema, editable }: { database: Database; view: DatabaseView; schema: Schema; editable: boolean }) {
  const save = (patch: Partial<DatabaseView>) => void updateView(view.id, patch).catch((err) => toast.error(err, 'Could not save the view settings.'));
  const disabled = !editable;

  switch (view.type) {
    case 'calendar': {
      const cfg = resolveCalendarConfig(database, view, schema);
      const dates = dateProps(database, schema);
      return (
        <div className="py-1">
          <MenuLabel>Calendar</MenuLabel>
          <Field label="Show rows by">
            {(id) =>
              dates.length ? (
                <Select id={id} value={cfg.datePropertyId} disabled={disabled} onChange={(v) => save({ calendar: { ...cfg, datePropertyId: v } })}>
                  {propOptions(dates)}
                </Select>
              ) : (
                <p className="text-[12px] text-fg-subtle">Add a Date property first.</p>
              )
            }
          </Field>
          <Field label="Range">
            {(id) => (
              <Select id={id} value={cfg.mode} disabled={disabled} onChange={(v) => save({ calendar: { ...cfg, mode: v === 'week' ? 'week' : 'month' } })}>
                <option value="month">Month</option>
                <option value="week">Week</option>
              </Select>
            )}
          </Field>
          <Check label="Show weekends" checked={cfg.showWeekends} disabled={disabled} onChange={(v) => save({ calendar: { ...cfg, showWeekends: v } })} />
        </div>
      );
    }

    case 'timeline': {
      const cfg = resolveTimelineConfig(database, view, schema);
      const dates = dateProps(database, schema);
      const tableIds = cfg.tableProperties ?? [];
      return (
        <div className="py-1">
          <MenuLabel>Timeline</MenuLabel>
          <Field label="Start date">
            {(id) =>
              dates.length ? (
                <Select id={id} value={cfg.startPropertyId} disabled={disabled} onChange={(v) => save({ timeline: { ...cfg, startPropertyId: v, endPropertyId: cfg.endPropertyId === v ? null : cfg.endPropertyId } })}>
                  {propOptions(dates)}
                </Select>
              ) : (
                <p className="text-[12px] text-fg-subtle">Add a Date property first.</p>
              )
            }
          </Field>
          <Field label="End date">
            {(id) => (
              <Select id={id} value={cfg.endPropertyId ?? ''} disabled={disabled} onChange={(v) => save({ timeline: { ...cfg, endPropertyId: v || null } })}>
                <option value="">Use the start date’s end</option>
                {propOptions(dates.filter((p) => p.id !== cfg.startPropertyId))}
              </Select>
            )}
          </Field>
          <Field label="Zoom">
            {(id) => (
              <Select id={id} value={cfg.zoom} disabled={disabled} onChange={(v) => save({ timeline: { ...cfg, zoom: v as typeof cfg.zoom } })}>
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="month">Month</option>
                <option value="quarter">Quarter</option>
              </Select>
            )}
          </Field>
          {database.dependencies ? (
            <Check label="Show dependency arrows" checked={cfg.showDependencies} disabled={disabled} onChange={(v) => save({ timeline: { ...cfg, showDependencies: v } })} />
          ) : (
            <p className="px-2 py-1 text-[11px] text-fg-subtle">Turn on dependencies for this database to draw arrows.</p>
          )}
          <MenuSeparator />
          <MenuLabel>Columns beside the timeline</MenuLabel>
          {orderedProps(database)
            .filter((p) => p.id !== database.titlePropertyId)
            .map((p) => (
              <Check
                key={p.id}
                label={p.name}
                checked={tableIds.includes(p.id)}
                disabled={disabled || (!tableIds.includes(p.id) && tableIds.length >= 4)}
                onChange={(on) => save({ timeline: { ...cfg, tableProperties: on ? [...tableIds, p.id] : tableIds.filter((x) => x !== p.id) } })}
              />
            ))}
        </div>
      );
    }

    case 'gallery': {
      const cfg = resolveGalleryConfig(database, view, schema);
      const files = orderedProps(database).filter((p) => p.type === 'files');
      return (
        <div className="py-1">
          <MenuLabel>Gallery</MenuLabel>
          <Field label="Card preview">
            {(id) => (
              <Select id={id} value={cfg.cardPreview} disabled={disabled} onChange={(v) => save({ gallery: { ...cfg, cardPreview: v as typeof cfg.cardPreview } })}>
                <option value="cover">Page cover (or first image)</option>
                <option value="content">Page content</option>
                <option value="files" disabled={!files.length}>
                  Files property
                </option>
                <option value="none">None</option>
              </Select>
            )}
          </Field>
          {cfg.cardPreview === 'files' && files.length > 0 && (
            <Field label="Files property">
              {(id) => (
                <Select id={id} value={cfg.filesPropertyId ?? ''} disabled={disabled} onChange={(v) => save({ gallery: { ...cfg, filesPropertyId: v || null } })}>
                  {propOptions(files)}
                </Select>
              )}
            </Field>
          )}
          <Field label="Card size">
            {(id) => (
              <Select id={id} value={cfg.cardSize} disabled={disabled} onChange={(v) => save({ gallery: { ...cfg, cardSize: v as typeof cfg.cardSize } })}>
                <option value="small">Small</option>
                <option value="medium">Medium</option>
                <option value="large">Large</option>
              </Select>
            )}
          </Field>
          <Check label="Fit image (don’t crop)" checked={cfg.fitImage} disabled={disabled} onChange={(v) => save({ gallery: { ...cfg, fitImage: v } })} />
        </div>
      );
    }

    case 'chart': {
      const cfg = resolveChartConfig(database, view, schema);
      const xs = chartXProps(database, schema);
      const nums = numberProps(database, schema);
      const groups = chartGroupProps(database, schema).filter((p) => p.id !== cfg.xPropertyId);
      const x = schema[cfg.xPropertyId];
      const measure = cfg.yAggregation === 'count' ? 'count' : cfg.yAggregation;
      return (
        <div className="py-1">
          <MenuLabel>Chart</MenuLabel>
          <Field label="Chart type">
            {(id) => (
              <Select id={id} value={cfg.chartType} disabled={disabled} onChange={(v) => save({ chart: { ...cfg, chartType: v as typeof cfg.chartType } })}>
                <option value="bar">Bar</option>
                <option value="line">Line</option>
                <option value="donut">Donut</option>
              </Select>
            )}
          </Field>
          <Field label={cfg.chartType === 'donut' ? 'Slices' : 'X axis'}>
            {(id) =>
              xs.length ? (
                <Select id={id} value={cfg.xPropertyId} disabled={disabled} onChange={(v) => save({ chart: { ...cfg, xPropertyId: v, groupPropertyId: cfg.groupPropertyId === v ? null : cfg.groupPropertyId } })}>
                  {propOptions(xs)}
                </Select>
              ) : (
                <p className="text-[12px] text-fg-subtle">Add a Select, Status, Person, Checkbox or Date property.</p>
              )
            }
          </Field>
          {isDateProp(x) && (
            <Field label="Group dates by">
              {(id) => (
                <Select id={id} value={cfg.dateBucket ?? 'month'} disabled={disabled} onChange={(v) => save({ chart: { ...cfg, dateBucket: v as NonNullable<typeof cfg.dateBucket> } })}>
                  {DATE_BUCKETS.map((b) => (
                    <option key={b} value={b}>
                      {b[0].toUpperCase() + b.slice(1)}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          )}
          <Field label={cfg.chartType === 'donut' ? 'Value' : 'Y axis'}>
            {(id) => (
              <Select
                id={id}
                value={measure}
                disabled={disabled}
                onChange={(v) => save({ chart: { ...cfg, yAggregation: v as ChartAggregation, yPropertyId: v === 'count' ? (cfg.yPropertyId ?? null) : (cfg.yPropertyId ?? nums[0]?.id ?? null) } })}
              >
                <option value="count">Count of rows</option>
                <option value="sum" disabled={!nums.length}>
                  Sum
                </option>
                <option value="avg" disabled={!nums.length}>
                  Average
                </option>
                <option value="median" disabled={!nums.length}>
                  Median
                </option>
                <option value="min" disabled={!nums.length}>
                  Minimum
                </option>
                <option value="max" disabled={!nums.length}>
                  Maximum
                </option>
              </Select>
            )}
          </Field>
          {cfg.yAggregation !== 'count' && nums.length > 0 && (
            <Field label="Of property">
              {(id) => (
                <Select id={id} value={cfg.yPropertyId ?? ''} disabled={disabled} onChange={(v) => save({ chart: { ...cfg, yPropertyId: v } })}>
                  {propOptions(nums)}
                </Select>
              )}
            </Field>
          )}
          {cfg.chartType !== 'donut' ? (
            <Field label={cfg.chartType === 'bar' ? 'Stack by' : 'One line per'}>
              {(id) => (
                <Select id={id} value={cfg.groupPropertyId ?? ''} disabled={disabled} onChange={(v) => save({ chart: { ...cfg, groupPropertyId: v || null } })}>
                  <option value="">None</option>
                  {propOptions(groups)}
                </Select>
              )}
            </Field>
          ) : (
            <p className="px-2 py-1 text-[11px] text-fg-subtle">Donut charts don’t split into groups.</p>
          )}
        </div>
      );
    }

    default:
      return null;
  }
}
