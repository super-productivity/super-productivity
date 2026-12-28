/**
 * What happens in one account. `helper` is the assistant; in the control it is a second real
 * device that does the same. `phone` is a real browser. '#x' stands for the id of what is titled x.
 */
type Step =
  | ['helper' | 'phone', string, Record<string, unknown>]
  | ['phone', 'offline' | 'online' | 'sync']
  | ['wait', number];

export interface Scenario {
  name: string;
  setup: [string, Record<string, unknown>][];
  steps: Step[];
}

const many = <T>(n: number, make: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => make(i));
const base: Scenario['setup'] = [
  ['change_project', { title: 'Home' }],
  ['change_project', { title: 'Work' }],
  ['change_tag', { title: 'red' }],
  ['change_tag', { title: 'blue' }],
  [
    'create_tasks',
    {
      tasks: [
        { title: 'a', projectId: '#Home', dueDay: null },
        { title: 'b', projectId: '#Home', tagIds: ['#red'], dueDay: null },
        { title: 'c', projectId: '#Work', dueDay: '@today' },
        { title: 'd', projectId: '#Work', dueDay: '@today' },
        { title: 'e' },
      ],
    },
  ],
  [
    'create_tasks',
    {
      tasks: [
        { title: 'a1', parentId: '#a' },
        { title: 'a2', parentId: '#a' },
      ],
    },
  ],
  ['notes', { content: 'note', projectId: '#Home' }],
];
const hundred: Scenario['setup'] = [
  ...base,
  ['create_tasks', { tasks: many(100, (i) => ({ title: `t${i}`, projectId: '#Work' })) }],
];
const repeating: Scenario['setup'] = [
  ...base,
  ['create_tasks', { tasks: [{ title: 'daily' }] }],
  [
    'repeating_tasks',
    { settings: { taskId: '#daily', quickSetting: 'DAILY', startDate: '@today' } },
  ],
  ['age_repeating', { id: '#repeat', day: '@yesterday', task: '#daily' }],
];
/** Both sides change something while the phone can't sync. */
const apart = (
  name: string,
  setup: Scenario['setup'],
  helper: [string, Record<string, unknown>][],
  phone: [string, Record<string, unknown>][],
  isPhoneFirst = false,
): Scenario => {
  const h = helper.map((s): Step => ['helper', ...s]);
  const p = phone.map((s): Step => ['phone', ...s]);
  return {
    name,
    setup,
    steps: [
      ['phone', 'offline'],
      ...(isPhoneFirst ? [...p, ...h] : [...h, ...p]),
      ['phone', 'online'],
    ],
  };
};
const edit = (...tasks: Record<string, unknown>[]): [string, Record<string, unknown>] => [
  'edit_tasks',
  { tasks },
];
const HOUR = 3_600_000;

export const SCENARIOS: Scenario[] = [
  {
    name: 'everything, one after the other',
    setup: base,
    steps: [
      [
        'helper',
        'create_tasks',
        { tasks: [{ title: 'new', projectId: '#Work', dueDay: '@today' }] },
      ],
      ['phone', 'sync'],
      ['phone', 'edit_tasks', { tasks: [{ id: '#new', title: 'new', isDone: true }] }],
      ['phone', 'sync'],
      [
        'helper',
        'edit_tasks',
        {
          tasks: [
            { id: '#a', projectId: '#Work' },
            { id: '#b', tagIds: ['#blue'] },
            { id: '#c', dueDay: '@tomorrow' },
          ],
        },
      ],
      ['helper', 'track_time', { id: '#a1', duration: HOUR }],
      ['helper', 'notes', { id: '#note', content: 'note', isPinnedToToday: true }],
      ['helper', 'archive_tasks', { ids: ['#new', '#e'] }],
      ['phone', 'sync'],
      ['phone', 'restore_tasks', { ids: ['#e'] }],
      ['phone', 'sync'],
      ['helper', 'edit_tasks', { tasks: [{ id: '#e', isDone: true }] }],
      ['helper', 'delete_tasks', { ids: ['#d'] }],
      ['helper', 'change_project', { id: '#Home', title: 'Home' }],
      ['helper', 'change_tag', { id: '#red', isDelete: true }],
      ['phone', 'sync'],
      ['phone', 'change_project', { id: '#Home', isDelete: true }],
      ['phone', 'sync'],
    ],
  },
  apart(
    '100 tasks changed, the phone changed others',
    hundred,
    [
      [
        'edit_tasks',
        {
          tasks: many(100, (i) => ({
            id: `#t${i}`,
            notes: `n${i}`,
            timeEstimate: 60000,
          })),
        },
      ],
    ],
    [
      edit({ id: '#a', notes: 'phone' }, { id: '#b', isDone: true }),
      ['create_tasks', { tasks: [{ title: 'p' }] }],
    ],
  ),
  apart(
    '100 tasks done, the phone changed ten of them',
    hundred,
    [['edit_tasks', { tasks: many(100, (i) => ({ id: `#t${i}`, isDone: true })) }]],
    [
      edit(...many(5, (i) => ({ id: `#t${i}`, notes: 'phone' })), {
        id: '#t5',
        dueDay: '@tomorrow',
      }),
      ['track_time', { id: '#t6', duration: HOUR }],
      ['delete_tasks', { ids: ['#t7'] }],
    ],
  ),
  apart(
    '100 tasks archived, the phone changed some',
    hundred,
    [['archive_tasks', { ids: many(100, (i) => `#t${i}`) }]],
    [edit({ id: '#t0', notes: 'phone' }), ['track_time', { id: '#t1', duration: HOUR }]],
  ),
  apart(
    'same field',
    base,
    [edit({ id: '#b', notes: 'helper' })],
    [edit({ id: '#b', notes: 'phone' })],
  ),
  apart(
    'same field, the phone first',
    base,
    [edit({ id: '#b', notes: 'helper' })],
    [edit({ id: '#b', notes: 'phone' })],
    true,
  ),
  apart(
    'other fields of the same task',
    base,
    [edit({ id: '#b', notes: 'helper', timeEstimate: HOUR })],
    [edit({ id: '#b', isDone: true }), edit({ id: '#b', tagIds: ['#red', '#blue'] })],
  ),
  apart(
    'archives what the phone tracks',
    base,
    [['archive_tasks', { ids: ['#b'] }]],
    [['track_time', { id: '#b', duration: HOUR }]],
  ),
  apart(
    'deletes what the phone changes',
    base,
    [['delete_tasks', { ids: ['#b'] }]],
    [edit({ id: '#b', notes: 'phone' })],
  ),
  apart(
    'changes what the phone deletes',
    base,
    [edit({ id: '#b', notes: 'helper' })],
    [['delete_tasks', { ids: ['#b'] }]],
  ),
  apart(
    'moves, the phone tags and plans',
    base,
    [edit({ id: '#b', projectId: '#Work' }, { id: '#a', projectId: '#Work' })],
    [edit({ id: '#b', tagIds: ['#blue'] }), edit({ id: '#a', dueDay: '@tomorrow' })],
  ),
  apart(
    'subtasks of the same parent',
    base,
    [
      ['create_tasks', { tasks: [{ title: 'a3', parentId: '#a' }] }],
      edit({ id: '#a1', isDone: true }),
    ],
    [
      ['create_tasks', { tasks: [{ title: 'a4', parentId: '#a' }] }],
      edit({ id: '#a2', isDone: true }),
    ],
  ),
  apart(
    'time on both sides',
    base,
    [['track_time', { id: '#b', duration: HOUR }]],
    [['track_time', { id: '#b', duration: 2 * HOUR }]],
  ),
  apart(
    'deletes a project, the phone adds to it',
    base,
    [['change_project', { id: '#Home', isDelete: true }]],
    [['create_tasks', { tasks: [{ title: 'p', projectId: '#Home' }] }]],
  ),
  apart(
    'deletes a tag, the phone uses it',
    base,
    [['change_tag', { id: '#blue', isDelete: true }]],
    [edit({ id: '#b', tagIds: ['#red', '#blue'] })],
  ),
  apart(
    'the same note',
    base,
    [['notes', { id: '#note', content: 'helper' }]],
    [['notes', { id: '#note', content: 'phone' }]],
  ),
  apart(
    'plans for today, the phone too',
    base,
    [
      edit({ id: '#a', dueDay: '@today' }, { id: '#e', dueDay: '@today' }),
      edit({ id: '#c', dueDay: '@tomorrow' }),
    ],
    [edit({ id: '#b', dueDay: '@today' }), edit({ id: '#d', isDone: true })],
  ),
  apart(
    'restores, the phone archives another',
    [...base, ['archive_tasks', { ids: ['#b'] }]],
    [['restore_tasks', { ids: ['#b'] }], edit({ id: '#b', notes: 'back' })],
    [['archive_tasks', { ids: ['#d'] }]],
  ),
  apart(
    'deletes 20 at once, the phone changed one',
    hundred,
    [['delete_tasks', { ids: many(20, (i) => `#t${i}`) }]],
    [edit({ id: '#t3', notes: 'phone' }), ['track_time', { id: '#t4', duration: HOUR }]],
  ),
  apart(
    'archives 20 at once, the phone deleted and archived some of them',
    hundred,
    [['archive_tasks', { ids: many(20, (i) => `#t${i}`) }]],
    [
      ['delete_tasks', { ids: ['#t3', '#t4', '#t30'] }],
      ['archive_tasks', { ids: ['#t5', '#t31'] }],
    ],
  ),
  apart(
    'a new day: both add the repeating task',
    repeating,
    [['start_day', {}], edit({ id: '#its task today', isDone: true })],
    [
      ['start_day', {}],
      ['track_time', { id: '#its task today', duration: HOUR }],
    ],
  ),
  apart(
    'a new day: done and archived, the phone adds it later',
    repeating,
    [
      ['start_day', {}],
      edit({ id: '#its task today', isDone: true }),
      ['archive_tasks', { ids: ['#its task today'] }],
    ],
    [['start_day', {}]],
  ),
  apart(
    'adds 100 tasks, the phone adds ten',
    base,
    [
      [
        'create_tasks',
        { tasks: many(100, (i) => ({ title: `h${i}`, projectId: '#Work' })) },
      ],
    ],
    [
      [
        'create_tasks',
        { tasks: many(10, (i) => ({ title: `p${i}`, projectId: '#Work' })) },
      ],
    ],
  ),
  {
    name: 'archives what the phone is tracking right now',
    setup: base,
    steps: [
      ['phone', 'start', { id: '#b' }],
      ['wait', 3000],
      ['helper', 'archive_tasks', { ids: ['#b'] }],
      ['wait', 3000],
      ['phone', 'sync'],
      ['phone', 'start', {}],
    ],
  },
];
