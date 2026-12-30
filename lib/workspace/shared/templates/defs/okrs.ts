import { b, day, lead, opt } from '../helpers';
import type { TemplateDefinition } from '../types';

const QUARTERS = [opt('q1', 'Q1', 'blue'), opt('q2', 'Q2', 'green'), opt('q3', 'Q3', 'orange'), opt('q4', 'Q4', 'purple')];
const HEALTH = [opt('onTrack', 'On track', 'green'), opt('atRisk', 'At risk', 'yellow'), opt('offTrack', 'Off track', 'red')];

export const okrs: TemplateDefinition = {
  id: 'okrs',
  version: 1,
  name: 'OKRs',
  description: 'Quarterly objectives with measurable key results; objective progress is the average of its key results.',
  icon: '🎯',
  category: 'planning',
  root: {
    kind: 'page',
    key: 'home',
    title: 'OKRs',
    icon: '🎯',
    content: [
      b.callout('Objectives say where we want to go; key results say how we’ll know we got there. Update each key result’s Current value and Progress every Friday.', '🎯', 'green'),
      b.h2('Objectives'),
      b.db('objectives'),
      b.h2('Key results'),
      b.db('keyResults'),
      b.h3('Writing good OKRs'),
      b.li(lead('Three to five objectives a quarter, ', 'each with two to four key results.')),
      b.li(lead('Key results are numbers, ', 'not tasks: “Enrol 30 learners”, not “Run an ad campaign”.')),
      b.li(lead('Progress is 0–100%. ', 'Reaching 70% on an ambitious key result is a good quarter.')),
    ],
    children: [
      {
        kind: 'database',
        key: 'objectives',
        title: 'Objectives',
        icon: '🏔️',
        titleName: 'Objective',
        properties: [
          { key: 'quarter', name: 'Quarter', type: 'select', options: QUARTERS },
          { key: 'year', name: 'Year', type: 'select', options: [opt('y2026', '2026', 'gray'), opt('y2027', '2027', 'default'), opt('y2028', '2028', 'gray')] },
          { key: 'owner', name: 'Owner', type: 'person', allowMultiple: false },
          { key: 'health', name: 'Health', type: 'select', options: HEALTH },
          { key: 'keyResults', name: 'Key results', type: 'relation', target: 'keyResults', reverse: 'objective' },
          { key: 'progress', name: 'Progress', type: 'rollup', relation: 'keyResults', target: 'progress', aggregation: 'average' },
          { key: 'krCount', name: 'KR count', type: 'rollup', relation: 'keyResults', target: 'title', aggregation: 'count' },
        ],
        views: [
          { name: 'This quarter', type: 'table', visible: ['quarter', 'year', 'owner', 'health', 'progress', 'krCount', 'keyResults'], groupBy: 'quarter' },
          { name: 'By health', type: 'board', groupBy: 'health', visible: ['owner', 'progress'] },
          { name: 'Progress chart', type: 'chart', chart: { chartType: 'bar', x: 'health', yAggregation: 'count' } },
        ],
        rows: [
          { key: 'school', title: 'Make MustardHQ School the first choice for career switchers', icon: '🎓', values: { quarter: 'q1', year: 'y2027', owner: 'me', health: 'onTrack' } },
          { key: 'clients', title: 'Grow repeat client revenue', icon: '🤝', values: { quarter: 'q1', year: 'y2027', health: 'atRisk' } },
          { key: 'ops', title: 'Run the business from one workspace', icon: '⚙️', values: { quarter: 'q1', year: 'y2027', health: 'onTrack' } },
        ],
      },
      {
        kind: 'database',
        key: 'keyResults',
        title: 'Key Results',
        icon: '📏',
        titleName: 'Key result',
        properties: [
          { key: 'objective', name: 'Objective', type: 'relation', target: 'objectives', reverse: 'keyResults', limit: 1 },
          { key: 'owner', name: 'Owner', type: 'person', allowMultiple: false },
          { key: 'baseline', name: 'Baseline', type: 'number', format: 'number' },
          { key: 'target', name: 'Target', type: 'number', format: 'number' },
          { key: 'current', name: 'Current', type: 'number', format: 'number' },
          { key: 'progress', name: 'Progress', type: 'number', format: 'percent', description: '0–100%. Roughly (current − baseline) ÷ (target − baseline).' },
          { key: 'health', name: 'Health', type: 'select', options: HEALTH },
          { key: 'due', name: 'Due', type: 'date' },
          { key: 'lastUpdated', name: 'Last updated', type: 'last_edited_time' },
        ],
        views: [
          { name: 'All key results', type: 'table', groupBy: 'objective', visible: ['owner', 'baseline', 'target', 'current', 'progress', 'health', 'due'], calculations: { progress: 'avg' } },
          { name: 'By health', type: 'board', groupBy: 'health', visible: ['objective', 'progress', 'owner'] },
          { name: 'Needs attention', type: 'table', filter: { conjunction: 'or', conditions: [{ property: 'health', operator: 'is', value: ['atRisk', 'offTrack'] }] }, visible: ['objective', 'progress', 'owner'] },
        ],
        rows: [
          { title: 'Enrol 60 learners across two cohorts', values: { objective: ['school'], baseline: 0, target: 60, current: 34, progress: 0.57, health: 'onTrack', due: day(90) } },
          { title: 'Average attendance rate of 85% or more', values: { objective: ['school'], baseline: 78, target: 85, current: 83, progress: 0.71, health: 'onTrack', due: day(90) } },
          { title: '70% of graduates in a relevant role within six months', values: { objective: ['school'], baseline: 55, target: 70, current: 58, progress: 0.2, health: 'atRisk', due: day(90) } },
          { title: '5 existing clients sign a second project', values: { objective: ['clients'], baseline: 0, target: 5, current: 1, progress: 0.2, health: 'atRisk', due: day(90) } },
          { title: 'Net promoter score of 50+ from clients', values: { objective: ['clients'], baseline: 38, target: 50, current: 44, progress: 0.5, health: 'onTrack', due: day(90) } },
          { title: 'Every team uses Workspace for projects and meetings', values: { objective: ['ops'], baseline: 0, target: 4, current: 3, progress: 0.75, health: 'onTrack', due: day(60) } },
          { title: 'Close the books within 5 working days of month end', values: { objective: ['ops'], baseline: 12, target: 5, current: 9, progress: 0.43, health: 'offTrack', due: day(90) } },
        ],
        rowTemplates: [
          {
            key: 'checkIn',
            title: 'New key result',
            isDefault: true,
            values: { health: 'onTrack', baseline: 0, progress: 0 },
            content: [
              b.h3('How we measure it'),
              b.p('Where the number comes from and how often it’s updated.'),
              b.h3('Weekly check-ins'),
              b.toggle('Week 1', [b.p('Progress, confidence (1–10) and what’s next.')]),
            ],
          },
        ],
      },
    ],
  },
};
