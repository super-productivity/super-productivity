// Ten scenes from everyday use for an assistant whose requests may have to wait for an app.
// Written by the referee before playing, without the builder's scenarios. Play them with
// --mailbox and without: then the assistant is one more ordinary device. A is the only app
// of the person unless there is a B. `told` says what the assistant has to hear.
const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1));
const scene = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'mailbox',
  line,
  right,
  steps,
  devices: ['A', 'M'],
  ...more,
});
const post = (title, more = {}) => [
  'api',
  'POST',
  '/tasks',
  { title, projectId: '$id:Home', ...more },
  title,
];
const patch = (t, body) => ['api', 'PATCH', `/tasks/{${t}}`, body];
const interrupted = (ms) =>
  scene(
    `w6-${ms}`,
    `The app is killed ${ms} ms after its start, while it carries out 60 new tasks and 5 changes`,
    'After the next start all 60 are there, each once, and the 5 changes.',
    [
      ['09:00', 'A', 'close'],
      [
        '09:10',
        'M',
        'batch',
        [
          ...range(60, (n) => post(`Point ${n}`)),
          ...['Report', 'Slides', 'Groceries', 'Seeds', 'Van'].map((t) =>
            patch(t, { notes: `about ${t}` }),
          ),
        ],
      ],
      ['09:20', 'A', 'openAndKill', ms],
      ['09:30', 'A', 'open'],
      ['09:40', 'A', 'done', 'Point 7'],
    ],
  );
export const DAYS = [
  scene(
    'w1',
    'In the evening the assistant plans things for today and tomorrow. The phone is opened the next morning',
    'What was meant for tomorrow is planned for that day, and what was meant for that evening for the day before.',
    [
      ['22:00', 'A', 'close'],
      [
        '22:30',
        'M',
        'batch',
        [
          patch('Report', { dueDay: '$day1' }),
          post('Pack bag', { dueDay: '$day1' }),
          post('Lock door', { dueDay: '$day0' }),
        ],
      ],
      ['+1 08:00', 'A', 'open'],
      ['+1 08:10', 'A', 'done', 'Pack bag'],
    ],
  ),
  scene(
    'w2',
    'The assistant renames and finishes a task whose timer runs on a phone without a network',
    'New name, done, and the 30 minutes.',
    [
      ['09:00', 'A', 'start', 'Report'],
      ['09:05', 'A', 'offline'],
      [
        '09:10',
        'M',
        'batch',
        [patch('Report', { title: 'Report, final', isDone: true })],
      ],
      ['09:30', 'A', 'stop'],
      ['09:40', 'A', 'online'],
    ],
    {
      fine: [['task Report', 'due,time']],
      checks: (see) => [['30 minutes', see('task Report').time === 'day 0: 30']],
    },
  ),
  scene(
    'w3',
    "In the morning, before any app is open, the assistant finishes today's copy of a repeating task and writes a note on it",
    'One copy, done, with the note.',
    [
      ['20:00', 'A', 'close'],
      [
        '+1 07:00',
        'M',
        'batch',
        [patch('daily call@0', { isDone: true, notes: 'called at seven' })],
      ],
      ['+1 08:00', 'A', 'open'],
      ['+1 08:10', 'A', 'work', 'Report', 5],
    ],
    {
      before: [
        ['repeat', 'daily call', 'Call Anna'],
        ['done', 'Call Anna'],
      ],
    },
  ),
  scene(
    'w4',
    'While a request to add notes to a task waits, the person finishes and archives that task',
    'The task is in the archive. The notes are on it, or the assistant is told that they are not.',
    [
      ['09:00', 'A', 'offline'],
      [
        '09:05',
        'M',
        'batch',
        [
          patch('Groceries', { notes: 'milk and eggs' }),
          patch('Seeds', { notes: 'basil' }),
        ],
      ],
      ['09:10', 'A', 'done', 'Groceries'],
      ['09:11', 'A', 'archive', 'Groceries'],
      ['09:30', 'A', 'online'],
    ],
    { fine: [['task Groceries', 'notes']] },
  ),
  scene(
    'w5',
    'Two assistants change the same task one after the other while the app is closed',
    "The later name, the first one's subtasks and the second one's plan.",
    [
      ['09:00', 'A', 'close'],
      [
        '09:10',
        'M',
        'batch',
        [
          patch('Report', { title: 'Report by one' }),
          [
            'api',
            'POST',
            '/tasks',
            { title: 'Outline', parentId: '$id:Report' },
            'Outline',
          ],
        ],
      ],
      [
        '09:20',
        'M2',
        'batch',
        [
          patch('Report', { title: 'Report by two', dueDay: '$day2' }),
          patch('Outline', { isDone: true }),
        ],
      ],
      ['10:00', 'A', 'open'],
    ],
    { devices: ['A', 'M', 'M2'] },
  ),
  ...[1500, 2500, 3500, 5000].map(interrupted),
  scene(
    'w7',
    'The assistant logs 30 minutes on a task while the person logs 20 on a phone without a network',
    '50 minutes, or the assistant is told that its 30 are not there.',
    [
      ['09:00', 'A', 'offline'],
      [
        '09:05',
        'M',
        'batch',
        [['api', 'POST', '/tasks/{Report}/time', { duration: 1_800_000, date: '$day0' }]],
      ],
      ['09:20', 'A', 'work', 'Report', 20],
      ['09:30', 'A', 'online'],
    ],
    { fine: [['task Report', 'time']] },
  ),
  scene(
    'w8',
    'A request to delete a task waits, and the person works on that task',
    'It is gone, or it is there with its 15 minutes and the assistant is told.',
    [
      ['09:00', 'A', 'offline'],
      [
        '09:05',
        'M',
        'batch',
        [
          ['api', 'DELETE', '/tasks/{Fix bike}'],
          ['api', 'DELETE', '/tasks/{Paint fence}'],
        ],
      ],
      ['09:20', 'A', 'work', 'Fix bike', 15],
      ['09:30', 'A', 'online'],
    ],
    {
      fine: [
        ['task Fix bike', '*'],
        ['task Paint fence', '*'],
      ],
    },
  ),
  scene(
    'w9',
    'The assistant adds two tasks while the app is closed, changes its mind about one and deletes it',
    'Only the other one is there.',
    [
      ['09:00', 'A', 'close'],
      ['09:05', 'M', 'batch', [post('Bread'), post('Butter')]],
      [
        '09:10',
        'M',
        'batch',
        [['api', 'DELETE', '/tasks/{Butter}'], patch('Bread', { title: 'Rye bread' })],
      ],
      ['10:00', 'A', 'open'],
    ],
  ),
  scene(
    'w10',
    'Over three days without an app the assistant sets up a project, moves tasks into it, finishes and archives some',
    'All of it is done in the end.',
    [
      ['20:00', 'A', 'close'],
      [
        '+1 09:00',
        'M',
        'batch',
        [
          ['project', 'Spring'],
          ...['Fix bike', 'Paint fence', 'Seeds'].map((t) =>
            patch(t, { projectId: '$id:Spring' }),
          ),
        ],
      ],
      [
        '+2 09:00',
        'M',
        'batch',
        [
          patch('Fix bike', { isDone: true }),
          patch('Seeds', { isDone: true, notes: 'all sown' }),
          [
            'api',
            'POST',
            '/tasks',
            { title: 'Buy paint', projectId: '$id:Spring' },
            'Buy paint',
          ],
        ],
      ],
      [
        '+3 09:00',
        'M',
        'batch',
        [
          ['api', 'POST', '/tasks/{Fix bike}/archive'],
          patch('Buy paint', { title: 'Buy green paint' }),
        ],
      ],
      ['+3 18:00', 'A', 'open'],
      ['+3 18:10', 'A', 'done', 'Buy paint'],
    ],
  ),
  // Later: the kill hits the work itself, and a second device takes over. The log says so.
  ...[
    'claim:0',
    'claim:60',
    'claim:150',
    'claim:300',
    'claim:600',
    'claim:1000',
    'report:0',
    'report:15',
    'report:40',
  ].flatMap((ms) => [
    { ...interrupted(ms), id: `x1-${String(ms).replace(':', '-')}` },
    scene(
      `x2-${String(ms).replace(':', '-')}`,
      `The phone is killed ${ms} ms after its start while it carries out requests, a tablet takes over, later the phone comes back`,
      'All 60 are there, each once, and the changes and the 30 minutes, each once.',
      [
        ['09:00', 'A', 'close'],
        ['09:00', 'B', 'close'],
        [
          '09:10',
          'M',
          'batch',
          [
            ...range(60, (n) => post(`Point ${n}`)),
            patch('Report', { notes: 'about it' }),
            [
              'api',
              'POST',
              '/tasks/{Seeds}/time',
              { duration: 1_800_000, date: '$day0' },
            ],
          ],
        ],
        ['09:20', 'A', 'openAndKill', ms],
        ['09:30', 'B', 'open'],
        ['09:40', 'B', 'done', 'Groceries'],
        ['10:00', 'A', 'open'],
        ['10:10', 'A', 'done', 'Slides'],
      ],
      { devices: ['A', 'B', 'M'] },
    ),
  ]),
];
