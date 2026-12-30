'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, Loader2 } from 'lucide-react';
import { connectGoogle, googleApi, isNotConnected, type CalendarOption, type CalendarSyncStatus } from '@/lib/workspace/client/googleApi';
import { relativeTime } from '@/lib/workspace/client/format';
import { toast } from '@/lib/workspace/client/toast';
import type { Database, PropertyDef } from '@/lib/workspace/shared/types';

interface Props {
  database: Database;
  property: PropertyDef & { type: 'date' };
  editable: boolean;
}

type Direction = 'push' | 'two_way';

/**
 * "Sync to Google Calendar" for a date property (mounted in the date property menu). Rows with
 * a date become events in the chosen calendar; two-way sync brings Calendar time changes back.
 * The person who turns it on owns the sync: their Google account creates the events.
 */
export function CalendarSyncSettings({ database, property, editable }: Props) {
  const [sync, setSync] = useState<CalendarSyncStatus | null | undefined>(undefined);
  const [calendars, setCalendars] = useState<CalendarOption[] | null>(null);
  const [needsConnect, setNeedsConnect] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ calendarId: '', direction: 'two_way' as Direction, addAssigneesAsAttendees: false, meetPropertyId: '' });

  const meetCandidates = useMemo(
    () => database.propertyOrder.map((id) => database.properties[id]).filter((p): p is PropertyDef => !!p && ['checkbox', 'select', 'status'].includes(p.type)),
    [database]
  );
  const hasPeople = useMemo(() => Object.values(database.properties).some((p) => p.type === 'person'), [database]);

  const load = useCallback(async () => {
    try {
      const { sync: s } = await googleApi.calendarSync(database.id, property.id);
      setSync(s);
      if (s) {
        setForm({
          calendarId: s.config.calendarId,
          direction: s.config.direction,
          addAssigneesAsAttendees: s.config.addAssigneesAsAttendees,
          meetPropertyId: s.config.meetPropertyId || '',
        });
      }
    } catch (err) {
      toast.error(err);
      setSync(null);
    }
  }, [database.id, property.id]);
  useEffect(() => void load(), [load]);

  const startEditing = async () => {
    setEditing(true);
    if (calendars) return;
    try {
      const { calendars: list } = await googleApi.calendars();
      setCalendars(list);
      setNeedsConnect(false);
      setForm((f) => ({ ...f, calendarId: f.calendarId && list.some((c) => c.id === f.calendarId) ? f.calendarId : list.find((c) => c.primary)?.id || list[0]?.id || '' }));
    } catch (err) {
      if (isNotConnected(err)) setNeedsConnect(true);
      else toast.error(err);
    }
  };

  const save = async () => {
    const cal = calendars?.find((c) => c.id === form.calendarId);
    if (!cal) return;
    setSaving(true);
    try {
      const res = await googleApi.setCalendarSync(database.id, property.id, {
        enabled: true,
        calendarId: cal.id,
        calendarName: cal.summary,
        direction: form.direction,
        addAssigneesAsAttendees: form.addAssigneesAsAttendees,
        meetPropertyId: form.meetPropertyId || null,
      });
      toast.success(`Syncing “${property.name}” to ${cal.summary}. Existing rows appear within a minute.`);
      if (form.direction === 'two_way' && res.pushAvailable === false) toast.show('Calendar changes will come back with the nightly resync (no public push address on this server).');
      setEditing(false);
      await load();
    } catch (err) {
      if (isNotConnected(err)) setNeedsConnect(true);
      else toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  const turnOff = async () => {
    if (!window.confirm('Stop syncing to Google Calendar? Events already created stay in the calendar.')) return;
    setSaving(true);
    try {
      await googleApi.setCalendarSync(database.id, property.id, null);
      setSync(null);
      setEditing(false);
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  };

  if (sync === undefined) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 text-[13px] text-fg-subtle">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Google Calendar…
      </div>
    );
  }

  return (
    <div className="px-3 py-2 text-[13px]">
      <p className="flex items-center gap-2 font-medium text-fg">
        <CalendarDays className="h-4 w-4 text-fg-muted" /> Google Calendar
        {sync && <span className="badge badge-green ml-auto">{sync.config.direction === 'two_way' ? 'Two-way' : 'One-way'}</span>}
      </p>

      {sync && !editing && (
        <div className="mt-1.5 space-y-1 text-fg-muted">
          <p>
            Syncing to <span className="text-fg">{sync.config.calendarName || sync.config.calendarId}</span>
            {!sync.isMine && <> via {sync.ownerName}’s account</>}.
          </p>
          <p className="text-[12px] text-fg-subtle">
            {sync.lastSyncAt ? `Last sync ${relativeTime(sync.lastSyncAt)}` : 'Waiting for the first sync…'}
            {sync.config.direction === 'two_way' && sync.twoWayStatus === 'nightly' && ' · Calendar changes return nightly'}
            {sync.config.direction === 'two_way' && sync.twoWayStatus === 'starting' && ' · Starting two-way sync…'}
          </p>
          {sync.lastError && <p className="alert alert-error mt-1 text-[12px]">{sync.lastError}</p>}
          {editable && (
            <div className="flex gap-2 pt-1">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void startEditing()} disabled={saving}>
                {sync.isMine ? 'Change' : 'Use my account'}
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void turnOff()} disabled={saving}>
                Turn off
              </button>
            </div>
          )}
        </div>
      )}

      {!sync && !editing && (
        <div className="mt-1.5">
          <p className="text-[12px] text-fg-subtle">Rows with a {property.name} become calendar events, with a link back to the row.</p>
          {editable ? (
            <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => void startEditing()}>
              Sync to Google Calendar
            </button>
          ) : (
            <p className="mt-1 text-[12px] text-fg-subtle">Only editors can turn this on.</p>
          )}
        </div>
      )}

      {editing && needsConnect && (
        <div className="mt-2">
          <p className="text-[12px] text-fg-muted">Connect your Google Calendar first. You’ll come back here afterwards.</p>
          <div className="mt-2 flex gap-2">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void connectGoogle('calendar').catch((e) => toast.error(e))}>
              Connect Google Calendar
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}

      {editing && !needsConnect && (
        <div className="mt-2 space-y-2">
          {!calendars ? (
            <p className="flex items-center gap-2 text-fg-subtle">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading your calendars…
            </p>
          ) : calendars.length === 0 ? (
            <p className="text-fg-subtle">You have no calendars you can add events to.</p>
          ) : (
            <>
              <label className="label" htmlFor={`cal-${property.id}`}>Calendar</label>
              <select id={`cal-${property.id}`} className="input py-1 text-[13px]" value={form.calendarId} onChange={(e) => setForm({ ...form, calendarId: e.target.value })}>
                {calendars.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.summary}
                    {c.primary ? ' (primary)' : ''}
                  </option>
                ))}
              </select>
              <fieldset className="space-y-1">
                <legend className="label">Direction</legend>
                {(
                  [
                    ['two_way', 'Two-way', 'Moving an event in Calendar updates the row'],
                    ['push', 'One-way', 'Only row changes update Calendar'],
                  ] as const
                ).map(([value, label, hint]) => (
                  <label key={value} className="flex cursor-pointer items-start gap-2">
                    <input type="radio" className="mt-1" name={`dir-${property.id}`} checked={form.direction === value} onChange={() => setForm({ ...form, direction: value })} />
                    <span>
                      <span className="text-fg">{label}</span>
                      <span className="block text-[11px] text-fg-subtle">{hint}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              {hasPeople && (
                <label className="flex cursor-pointer items-start gap-2">
                  <input type="checkbox" className="mt-1" checked={form.addAssigneesAsAttendees} onChange={(e) => setForm({ ...form, addAssigneesAsAttendees: e.target.checked })} />
                  <span>
                    <span className="text-fg">Invite assignees</span>
                    <span className="block text-[11px] text-fg-subtle">People in person properties get a calendar invite.</span>
                  </span>
                </label>
              )}
              {meetCandidates.length > 0 && (
                <>
                  <label className="label" htmlFor={`meet-${property.id}`}>Add a Google Meet link when</label>
                  <select id={`meet-${property.id}`} className="input py-1 text-[13px]" value={form.meetPropertyId} onChange={(e) => setForm({ ...form, meetPropertyId: e.target.value })}>
                    <option value="">Never</option>
                    {meetCandidates.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.type === 'checkbox' ? `${p.name} is ticked` : `${p.name} mentions a meeting / call`}
                      </option>
                    ))}
                  </select>
                </>
              )}
              <div className="flex gap-2 pt-1">
                <button type="button" className="btn btn-primary btn-sm" disabled={saving || !form.calendarId} onClick={() => void save()}>
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : sync ? 'Save' : 'Start syncing'}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)} disabled={saving}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
