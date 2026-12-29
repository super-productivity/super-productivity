// Scenes to break an assistant with. Play them with --mcp and without: what does the MCP do
// that one more ordinary device wouldn't? Same form as days.mjs.
const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1));
const scene = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'mcp',
  line,
  right,
  steps,
  devices: ['A', 'B', 'M'],
  ...more,
});
const post = (title, name = title) => [
  'api',
  'POST',
  '/tasks',
  { title, projectId: '$id:Home' },
  name,
];
const patch = (t, body) => ['api', 'PATCH', `/tasks/{${t}}`, body];
const items = range(100, (n) => post(`Item ${n}`));
const cut = (ms) =>
  scene(
    `m3-${ms}`,
    `The assistant's process is killed ${ms} ms into a call that adds 50 tasks`,
    'Some, all or none of the 50 are there, each at most once, on all devices. Nothing else is missing, and the next call works.',
    [
      ['09:00', 'A', 'rename', 'Report', 'Before'],
      ['09:10', 'M', 'cutOff', ms, range(50, (n) => post(`Cut ${n}`))],
      [
        '09:20',
        'M',
        'batch',
        [post('Afterwards'), patch('Groceries', { notes: 'after' })],
      ],
      ['09:30', 'A', 'done', 'Afterwards'],
    ],
    {
      fine: [[/^task "?Cut/, '*']],
      checks: (see) => {
        const cuts = see
          .keys()
          .filter((k) => /Cut \d/.test(k))
          .map((k) => see(k).title);
        return [
          [
            `none is doubled (${cuts.length} are there)`,
            new Set(cuts).size === cuts.length,
          ],
        ];
      },
    },
  );
export const DAYS = [
  scene(
    'm1',
    'Two assistants and a person all add and change things at the same moment',
    'All of it is there, each once.',
    [
      [
        '09:10',
        'M',
        'together',
        {
          M: [
            ['batch', range(40, (n) => post(`One ${n}`))],
            [
              'batch',
              [
                patch('Report', { notes: 'by one' }),
                patch('Seeds', { title: 'Seeds, one' }),
              ],
            ],
          ],
          M2: [
            ['batch', range(40, (n) => post(`Two ${n}`))],
            [
              'batch',
              [patch('Slides', { notes: 'by two' }), patch('Seeds', { notes: 'by two' })],
            ],
          ],
          A: range(6, (n) => ['add', `Person ${n}`, 'Work']),
          B: [
            ['done', 'Groceries'],
            ['work', 'Report', 20],
            ['rename', 'Fix bike', 'Repair'],
          ],
        },
      ],
      ['09:30', 'M', 'batch', range(40, (n) => patch(`Two ${n}`, { isDone: true }))],
    ],
    { devices: ['A', 'B', 'M', 'M2'] },
  ),
  scene(
    'm2',
    'A person adds, ticks and renames again and again while the assistant changes 100 tasks',
    'Everything of both is there.',
    [
      ['09:00', 'M', 'batch', items],
      [
        '09:10',
        'M',
        'together',
        {
          M: [['batch', range(100, (n) => patch(`Item ${n}`, { notes: `note ${n}` }))]],
          A: range(8, (n) => ['rename', `Item ${n * 10}`, `Item ${n * 10}, mine`]),
          B: [
            ...range(5, (n) => ['done', `Item ${n * 7}`]),
            ['add', 'Bread', 'Home'],
            ['work', 'Item 3', 15],
          ],
        },
      ],
    ],
    { fine: [[/^task Item (7|14|21|28|35)$/, 'due']] },
  ),
  scene(
    'm4',
    'The assistant and a person archive and restore the same tasks at the same moment',
    'Each task is in one place, the same on all.',
    [
      ['09:00', 'M', 'batch', range(12, (n) => post(`Old ${n}`))],
      ['09:05', 'A', 'done', ...range(12, (n) => `Old ${n}`)],
      [
        '09:10',
        'M',
        'together',
        {
          M: [['batch', range(12, (n) => ['api', 'POST', `/tasks/{Old ${n}}/archive`])]],
          A: [
            ['archive', 'Old 1'],
            ['rename', 'Old 5', 'Old 5, kept'],
            ['archive', 'Old 2'],
          ],
          B: [['notes', 'Old 7', 'important']],
        },
      ],
      [
        '09:20',
        'M',
        'batch',
        range(6, (n) => ['api', 'POST', `/tasks/{Old ${n}}/restore`]),
      ],
    ],
  ),
  ...[60, 200, 400, 700, 1100, 1600].map(cut),
];
