'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarDays, ExternalLink, FileText, Loader2, Video } from 'lucide-react';
import { connectGoogle, googleApi, type UpcomingEvent } from '@/lib/workspace/client/googleApi';
import { useWorkspaceId, useWorkspaceStore } from '@/lib/workspace/client/store';
import { toast } from '@/lib/workspace/client/toast';
import { pageHref } from '@/lib/workspace/client/tree';

function when(e: UpcomingEvent): string {
  if (!e.start) return '';
  const start = new Date(e.allDay ? `${e.start}T12:00:00` : e.start);
  const today = new Date();
  const tomorrow = new Date(Date.now() + 86_400_000);
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const day = sameDay(start, today) ? 'Today' : sameDay(start, tomorrow) ? 'Tomorrow' : start.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  if (e.allDay) return `${day} · all day`;
  return `${day} · ${start.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
}

/** Home: the member's next Google Calendar events, with "Create meeting notes". */
export function UpcomingEvents({ max = 6, days = 7 }: { max?: number; days?: number }) {
  const router = useRouter();
  const workspaceId = useWorkspaceId();
  const upsertPage = useWorkspaceStore((s) => s.upsertPage);
  const [state, setState] = useState<{ connected: boolean; reason?: string; events: UpcomingEvent[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    googleApi
      .upcomingEvents({ max, timeMax: new Date(Date.now() + days * 86_400_000).toISOString() })
      .then((s) => !cancelled && setState(s))
      .catch(() => !cancelled && setState({ connected: false, reason: 'error', events: [] }));
    return () => {
      cancelled = true;
    };
  }, [max, days]);

  const notes = async (e: UpcomingEvent) => {
    setBusy(e.id);
    try {
      const { page } = await googleApi.createMeetingNotes(e.id);
      upsertPage(page);
      router.push(pageHref(workspaceId, page.id));
    } catch (err) {
      toast.error(err);
      setBusy(null);
    }
  };

  // Hidden entirely when the server has no Google setup or loading failed.
  if (state && !state.connected && (state.reason === 'google_not_configured' || state.reason === 'error')) return null;

  return (
    <section className="card p-4">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
        <CalendarDays className="h-4 w-4 text-fg-muted" /> Upcoming events
      </h2>
      {!state ? (
        <p className="mt-3 flex items-center gap-2 text-sm text-fg-subtle">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : !state.connected ? (
        <div className="mt-2">
          <p className="text-[13px] text-fg-muted">See your next meetings here and turn them into notes in one click.</p>
          <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => void connectGoogle('calendar').catch((err) => toast.error(err))}>
            Connect Google Calendar
          </button>
        </div>
      ) : state.events.length === 0 ? (
        <p className="mt-2 text-[13px] text-fg-subtle">Nothing in the next {days} days.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {state.events.map((e) => (
            <li key={e.id} className="group flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-fg">
                  {e.fromWorkspace && e.pageId ? (
                    <a href={pageHref(workspaceId, e.pageId)} className="hover:underline">
                      {e.summary}
                    </a>
                  ) : (
                    e.summary
                  )}
                </p>
                <p className="truncate text-[12px] text-fg-subtle">
                  {when(e)}
                  {e.location ? ` · ${e.location}` : ''}
                  {e.responseStatus === 'needsAction' ? ' · not answered' : ''}
                </p>
              </div>
              {e.meetLink && (
                <a href={e.meetLink} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm" title="Join Google Meet">
                  <Video className="h-3.5 w-3.5" />
                </a>
              )}
              <button type="button" className="btn btn-ghost btn-sm opacity-70 group-hover:opacity-100" disabled={!!busy} onClick={() => void notes(e)} title="Create meeting notes">
                {busy === e.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
              </button>
              {e.htmlLink && (
                <a href={e.htmlLink} target="_blank" rel="noopener noreferrer" className="btn btn-ghost btn-sm" title="Open in Google Calendar">
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
