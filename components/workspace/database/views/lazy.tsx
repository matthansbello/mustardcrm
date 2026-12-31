'use client';
/**
 * Code-split database views (notionprd.md §9.3 performance budget). Table, board and list
 * stay in the main chunk; calendar, timeline, gallery, chart and form load on first use.
 */
import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';

function ViewLoading() {
  return (
    <div role="status" className="flex h-40 items-center justify-center gap-2 text-[13px] text-fg-subtle">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading view…
    </div>
  );
}

export const CalendarView = dynamic(() => import('./CalendarView').then((m) => m.CalendarView), { loading: ViewLoading });
export const TimelineView = dynamic(() => import('./TimelineView').then((m) => m.TimelineView), { loading: ViewLoading });
export const GalleryView = dynamic(() => import('./GalleryView').then((m) => m.GalleryView), { loading: ViewLoading });
export const ChartView = dynamic(() => import('./ChartView').then((m) => m.ChartView), { loading: ViewLoading });
export const FormView = dynamic(() => import('./FormView').then((m) => m.FormView), { loading: ViewLoading });
