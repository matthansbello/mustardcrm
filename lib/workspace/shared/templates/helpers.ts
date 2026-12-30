/**
 * Terse builders used by the template definitions. They return plain objects, so a
 * definition stays JSON-serialisable.
 */
import type { Color } from '../types';
import type { CalloutTone, TplBlock, TplDate, TplOption, TplText } from './types';

export const opt = (key: string, name: string, color: Color): TplOption => ({ key, name, color });

/** Date relative to the install day (optionally a range). */
export const day = (offsetDays: number, endOffsetDays?: number): TplDate =>
  endOffsetDays === undefined ? { offsetDays } : { offsetDays, endOffsetDays };

/** Date-time relative to the install day. */
export const at = (offsetDays: number, time: string): TplDate => ({ offsetDays, time });

export const b = {
  h1: (text: TplText): TplBlock => ({ type: 'heading', level: 1, text }),
  h2: (text: TplText): TplBlock => ({ type: 'heading', level: 2, text }),
  h3: (text: TplText): TplBlock => ({ type: 'heading', level: 3, text }),
  p: (text?: TplText): TplBlock => (text === undefined ? { type: 'paragraph' } : { type: 'paragraph', text }),
  li: (text: TplText, children?: TplBlock[]): TplBlock => (children ? { type: 'bullet', text, children } : { type: 'bullet', text }),
  ol: (text: TplText, children?: TplBlock[]): TplBlock => (children ? { type: 'numbered', text, children } : { type: 'numbered', text }),
  todo: (text: TplText, checked = false): TplBlock => (checked ? { type: 'check', text, checked } : { type: 'check', text }),
  toggle: (text: TplText, children: TplBlock[]): TplBlock => ({ type: 'toggle', text, children }),
  callout: (text: TplText, emoji = '💡', tone: CalloutTone = 'default'): TplBlock => ({ type: 'callout', text, emoji, tone }),
  quote: (text: TplText): TplBlock => ({ type: 'quote', text }),
  hr: (): TplBlock => ({ type: 'divider' }),
  toc: (): TplBlock => ({ type: 'toc' }),
  db: (database: string): TplBlock => ({ type: 'database', database }),
  link: (page: string): TplBlock => ({ type: 'pageLink', page }),
};

/** Bold lead-in followed by plain text: "**Label** rest". */
export const lead = (label: string, rest: string): TplText => [{ text: label, bold: true }, { text: rest }];
