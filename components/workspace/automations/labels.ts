import { ACTION_LABEL } from '@/lib/workspace/core/automations/engine';
import type { ActionValue, AutomationAction, AutomationTrigger, Database } from '@/lib/workspace/shared/types';

export { ACTION_LABEL };

export const TRIGGER_LABEL: Record<AutomationTrigger['type'], string> = {
  page_added: 'Page added',
  property_edited: 'Property edited',
  date_arrives: 'Date arrives',
  scheduled: 'Every… (schedule)',
  form_submitted: 'Form submitted',
  button_clicked: 'Button clicked',
  webhook: 'Webhook received',
};

export const VALUE_KIND_LABEL: Record<ActionValue['kind'], string> = {
  literal: 'Set to',
  trigger_user: 'Person who triggered it',
  now: 'Now (time it runs)',
  today: 'Today',
  clear: 'Clear',
  relation_add: 'Add pages',
  trigger_page: 'The triggering page',
};

export const SCHEDULE_PRESETS: { label: string; cron: string }[] = [
  { label: 'Every day at 9:00', cron: '0 9 * * *' },
  { label: 'Every weekday at 9:00', cron: '0 9 * * 1-5' },
  { label: 'Every Monday at 9:00', cron: '0 9 * * 1' },
  { label: 'Every hour', cron: '0 * * * *' },
  { label: 'First of every month at 9:00', cron: '0 9 1 * *' },
];

export const TIMEZONES = ['Africa/Lagos', 'UTC', 'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore'];

export function describeTrigger(trigger: AutomationTrigger, database: Database | null): string {
  const prop = (id: string | null | undefined) => (id && database?.properties[id]?.name) || 'a property';
  switch (trigger.type) {
    case 'page_added':
      return 'When a page is added';
    case 'property_edited':
      return `When ${prop(trigger.propertyId)} is edited`;
    case 'date_arrives': {
      const off = trigger.offsetDays || 0;
      const when = off === 0 ? 'is today' : off < 0 ? `is in ${-off} day${off === -1 ? '' : 's'}` : `was ${off} day${off === 1 ? '' : 's'} ago`;
      return `When ${prop(trigger.propertyId)} ${when} (${trigger.time || '09:00'})`;
    }
    case 'scheduled': {
      const preset = SCHEDULE_PRESETS.find((p) => p.cron === trigger.cron);
      return `${preset ? preset.label : `Schedule ${trigger.cron}`} (${trigger.timezone})`;
    }
    case 'form_submitted':
      return 'When a form is submitted';
    case 'button_clicked':
      return trigger.propertyId ? `When ${prop(trigger.propertyId)} is clicked` : 'When any button is clicked';
    case 'webhook':
      return 'When a webhook is received';
  }
}

export function describeActions(actions: AutomationAction[]): string {
  if (!actions.length) return 'No actions';
  const first = ACTION_LABEL[actions[0].type];
  return actions.length === 1 ? first : `${first} + ${actions.length - 1} more`;
}

export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff)) return '';
  const min = Math.round(diff / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return d < 30 ? `${d}d ago` : new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const TEMPLATE_HINT = 'Use {{title}}, {{url}}, {{user}}, {{today}} or {{Property name}}.';
