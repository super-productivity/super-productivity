// The referee's days. Each one is a line of plain words, what a person expects of it
// (`right`, written before any engine played it), and the steps.
//
// A is the computer, B the phone, C a laptop, M the assistant: one more device in the
// account that changes things through the app's interface for other programs. Everybody
// starts with the account in `WORLD` (lib/player.mjs). Whoever is open and online sends
// every change at once and gets the others' at once, as in the app.
//
// `checks` says `right` for the machine. Everything else has to be as on one device that
// did the same in the order of time, except what `fine` names (see lib/judge.mjs).
const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i + 1));
const person = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'person',
  line,
  right,
  steps,
  ...more,
});
const assistant = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'assistant',
  line,
  right,
  steps,
  devices: ['A', 'B', 'M'],
  ...more,
});
const isSomewhere = (see, name) =>
  !see.has(`task ${name}`) || !['NOWHERE', undefined].includes(see(`task ${name}`).place);

export const DAYS = [
  person(
    'p01',
    'An old task with a subtask comes back from the archive, is worked on and archived again',
    'It is in the archive again with both subtasks and all the time, the old and the new.',
    [
      ['09:00', 'B', 'close'],
      ['09:05', 'A', 'restore', 'Taxes'],
      ['09:10', 'A', 'sub', 'Letter', 'Taxes'],
      ['09:30', 'A', 'work', 'Receipts', 15],
      ['11:00', 'B', 'open'],
      ['11:05', 'B', 'done', 'Letter'],
      ['17:00', 'A', 'done', 'Taxes'],
      ['17:05', 'A', 'archive', 'Taxes'],
      ['+1 09:00', 'B', 'rename', 'Seeds', 'Seeds and pots'],
    ],
  ),
  person(
    'p02',
    'The phone tracks time on a task while the computer puts it under another one',
    "It is a subtask now, with the 30 minutes. Whether it is planned for today doesn't matter.",
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'start', 'Fix bike'],
      ['09:10', 'A', 'toSub', 'Fix bike', 'Move house'],
      ['09:35', 'B', 'stop'],
      ['10:00', 'B', 'online'],
    ],
    { fine: [['task Fix bike', 'due']] },
  ),
  person(
    'p04',
    'The computer deletes a project while the phone adds a task to it',
    'Two results are fine: all of it is gone, or project and new task are there. Not fine: a task that nobody can find, or devices that differ.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'add', 'Water plants', 'Garden'],
      ['09:20', 'A', 'removeProject', 'Garden'],
      ['10:00', 'B', 'online'],
    ],
    {
      fine: [
        [/^task (Water plants|Seeds)$/, '*'],
        ['project Garden', '*'],
      ],
      checks: (see) => [
        ['the new task can be found', isSomewhere(see, 'Water plants')],
        ['the old one too', isSomewhere(see, 'Seeds')],
      ],
    },
  ),
  person(
    'p05',
    'A project goes to the archive and comes back, while the phone finishes things in it',
    'The project is back, what the phone ticked is ticked, its time is there.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'done', 'Paint fence'],
      ['09:20', 'B', 'work', 'Groceries', 10],
      ['09:30', 'A', 'archiveProject', 'Home'],
      ['10:00', 'B', 'online'],
      ['+1 09:00', 'A', 'unarchiveProject', 'Home'],
    ],
  ),
  person(
    'p07',
    'The computer copies a whole project while the phone changes the original',
    "The copy has all tasks and subtasks as the computer saw them. The original has the phone's changes.",
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'rename', 'Paint fence', 'Paint the fence white'],
      ['09:10', 'A', 'copyProject', 'Home', 'Home 2'],
      ['09:20', 'B', 'done', 'Boxes'],
      ['10:00', 'B', 'online'],
    ],
    {
      fine: [[/ in Home 2$/, '*']],
      checks: (see) =>
        ['Paint fence', 'Groceries', 'Fix bike', 'Move house', 'Boxes', 'Van'].map(
          (t) => [
            `the copy has ${t}`,
            ['list', 'under its parent'].includes(see(`task "${t}" in Home 2`).place),
          ],
        ),
    },
  ),
  person(
    'p08',
    'The computer sorts a project into sections while the phone moves one of the tasks away',
    'The task is in the other project and in no section. The others are in theirs.',
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'A', 'section', 'This week', 'Work'],
      ['09:06', 'A', 'section', 'Later', 'Work'],
      ['09:07', 'A', 'toSection', 'Report', 'This week'],
      ['09:08', 'A', 'toSection', 'Slides', 'This week'],
      ['09:09', 'A', 'toSection', 'Call Anna', 'Later'],
      ['09:20', 'B', 'move', 'Slides', 'Home'],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p09',
    'Two devices put the same task into different sections',
    'It is in the section somebody chose last, and only there.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'toSection', 'Report', 'Later'],
      ['09:15', 'B', 'toSection', 'Slides', 'Later'],
      ['09:20', 'A', 'toSection', 'Report', 'This week'],
      ['10:00', 'B', 'online'],
    ],
    {
      before: [
        ['section', 'This week', 'Work'],
        ['section', 'Later', 'Work'],
      ],
    },
  ),
  person(
    'p10',
    'The computer deletes a section that the phone just renamed and filled',
    'The section is gone, or it is there with the new name. Both are fine. All tasks stay in the project.',
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'toSection', 'Call Anna', 'This week'],
      ['09:10', 'B', 'renameSection', 'This week', 'Before Friday'],
      ['09:15', 'A', 'removeSection', 'This week'],
      ['10:00', 'B', 'online'],
    ],
    {
      before: [
        ['section', 'This week', 'Work'],
        ['toSection', 'Report', 'This week'],
        ['toSection', 'Slides', 'This week'],
      ],
      fine: [
        ['section This week', '*'],
        [/^task (Report|Slides|Call Anna)$/, 'section'],
      ],
    },
  ),
  person(
    'p11',
    'The computer puts projects into a folder while the phone makes a new project',
    'The folder has its two projects, and the new project is there with its task.',
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'A', 'folder', 'Private'],
      ['09:06', 'A', 'toFolder', 'Home', 'Private'],
      ['09:07', 'A', 'toFolder', 'Garden', 'Private'],
      ['09:10', 'B', 'project', 'Car'],
      ['09:11', 'B', 'add', 'Oil change', 'Car'],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p13',
    'One device renames a board while the other adds a column',
    'The board has the new name and the new column.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'addColumn', 'Kanban', 'Waiting'],
      ['09:20', 'A', 'renameBoard', 'Kanban', 'Flow'],
      ['10:00', 'B', 'online'],
    ],
    { before: [['board', 'Kanban', ['Todo', 'Doing']]] },
  ),
  person(
    'p14',
    'Both devices put different cards on the same board',
    'All three cards are on it.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'card', 'Kanban', 'Todo', 'Fix bike'],
      ['09:15', 'A', 'card', 'Kanban', 'Todo', 'Report'],
      ['09:20', 'A', 'card', 'Kanban', 'Doing', 'Slides'],
      ['10:00', 'B', 'online'],
    ],
    { before: [['board', 'Kanban', ['Todo', 'Doing']]] },
  ),
  person(
    'p15',
    'The computer changes the notes of a repeating task while the phone skips one of its days',
    'The skipped day stays empty, and later copies have the new notes.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'skip', 'daily call', 2],
      ['09:20', 'A', 'editRepeat', 'daily call', { notes: 'ask for numbers' }],
      ['10:00', 'B', 'online'],
      ['+1 09:00', 'A', 'done', 'daily call@0'],
      ['+2 09:00', 'A', 'work', 'Report', 10],
      ['+3 09:00', 'B', 'work', 'Report', 10],
    ],
    { before: [['repeat', 'daily call', 'Call Anna']] },
  ),
  person(
    'p16',
    "Both devices make the morning's copy of a repeating task, the phone without a network",
    'There is one copy, it is done, and it has the 20 minutes.',
    [
      ['22:00', 'B', 'close'],
      ['22:01', 'B', 'offline'],
      ['+1 07:30', 'B', 'open'],
      ['+1 07:40', 'B', 'done', 'daily call@0'],
      ['+1 08:30', 'A', 'work', 'daily call@0', 20],
      ['+1 09:00', 'B', 'online'],
    ],
    {
      before: [
        ['repeat', 'daily call', 'Call Anna'],
        ['done', 'Call Anna'],
      ],
    },
  ),
  person(
    'p17',
    'Each device skips another day of the same repeating task',
    'Both days stay empty, the other days have their copy.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'skip', 'daily call', 2],
      ['09:20', 'A', 'skip', 'daily call', 3],
      ['10:00', 'B', 'online'],
      ['+1 09:00', 'A', 'done', 'daily call@0'],
      ['+2 09:00', 'A', 'work', 'Report', 10],
      ['+3 09:00', 'A', 'work', 'Report', 10],
      ['+4 09:00', 'A', 'work', 'Report', 10],
    ],
    {
      before: [
        ['repeat', 'daily call', 'Call Anna'],
        ['done', 'Call Anna'],
      ],
    },
  ),
  person(
    'p20',
    'The phone is off for two weeks while the computer is used every day, then it is used on the train and comes back',
    'Everything of the two weeks is there on both, and what the phone did on the train too.',
    [
      ['12:00', 'B', 'close'],
      ...range(13, (n) => [
        [`+${n} 09:00`, 'A', 'done', 'daily call@0'],
        [`+${n} 09:10`, 'A', 'add', `Job ${n}`, 'Work', { due: 0 }],
        [`+${n} 11:00`, 'A', 'work', 'Report', 10 + n],
        [`+${n} 16:00`, 'A', ...(n % 3 ? ['done', `Job ${n}`] : ['plan', `Job ${n}`, 2])],
        [`+${n} 17:00`, 'A', 'finishDay'],
      ]).flat(),
      ['+14 07:00', 'B', 'offline'],
      ['+14 07:01', 'B', 'open'],
      ['+14 07:10', 'B', 'notes', 'Report', 'three pages'],
      ['+14 07:12', 'B', 'add', 'Buy tickets', 'Home'],
      ['+14 07:15', 'B', 'done', 'Groceries'],
      ['+14 08:00', 'B', 'online'],
      ['+14 08:30', 'A', 'rename', 'Fix bike', 'Repair bike'],
    ],
    {
      before: [
        ['repeat', 'daily call', 'Call Anna'],
        ['done', 'Call Anna'],
      ],
    },
  ),
  person(
    'p21',
    'A new phone joins in the evening and is used at once, while the computer is off',
    'The phone has everything, and the computer gets all the phone did.',
    [
      ['09:00', 'A', 'add', 'Invoice', 'Work', { due: 0 }],
      ['10:00', 'A', 'work', 'Invoice', 50],
      ['12:00', 'A', 'note', 'Trip', 'Home', 'pack charger'],
      ['16:00', 'A', 'done', 'Invoice', 'Fix bike'],
      ['17:00', 'A', 'finishDay'],
      ['17:05', 'A', 'close'],
      ['20:00', 'B', 'join'],
      ['20:01', 'B', 'done', 'Groceries'],
      ['20:02', 'B', 'editNote', 'Trip', 'pack charger and towel'],
      ['20:03', 'B', 'restore', 'Invoice'],
      ['20:04', 'B', 'sub', 'Send it', 'Invoice'],
      ['+1 09:00', 'A', 'open'],
      ['+1 09:05', 'A', 'done', 'Send it'],
    ],
    { later: ['B'] },
  ),
  person(
    'p22',
    'An account with 10,000 tasks: the phone works without a network, the computer goes on',
    'Every change of both is there, and no other task has changed.',
    [
      ['09:00', 'B', 'offline'],
      ...range(6, (n) => [`09:1${n}`, 'B', 'add', `Phone ${n}`, 'Home']),
      ['09:20', 'B', 'done', 'Groceries'],
      ['09:21', 'B', 'work', 'Report', 20],
      ...range(4, (n) => [`09:3${n}`, 'A', 'add', `Computer ${n}`, 'Work']),
      ['09:40', 'A', 'done', 'Fix bike'],
      ['09:41', 'A', 'archive', 'Fix bike'],
      ['10:00', 'B', 'online'],
    ],
    { before: [['fill', 3000, 7000]] },
  ),
  person(
    'p23',
    'Both devices take the same appointment from the calendar as a task',
    "It is there once, with the phone's notes and the computer's time.",
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'takeEvent', 'Dentist', 'Appointments', 0, '15:00'],
      ['09:11', 'B', 'notes', 'Dentist', 'bring card'],
      ['09:20', 'A', 'takeEvent', 'Dentist', 'Appointments', 0, '15:00'],
      ['09:50', 'A', 'work', 'Dentist', 25],
      ['10:00', 'B', 'online'],
    ],
    { before: [['calendar', 'Appointments', 'Home']] },
  ),
  person(
    'p24',
    'One device renames a calendar, the other gives it a colour',
    'It has the new name and the colour.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'editCalendar', 'Appointments', { color: '#aa0000' }],
      ['09:20', 'A', 'editCalendar', 'Appointments', { name: 'Private' }],
      ['10:00', 'B', 'online'],
    ],
    { before: [['calendar', 'Appointments', 'Home']] },
  ),
  person('p25', 'Both devices attach a link to the same task', 'Both links are there.', [
    ['09:00', 'B', 'offline'],
    ['09:10', 'B', 'link', 'Report', 'photo'],
    ['09:20', 'A', 'link', 'Report', 'draft'],
    ['10:00', 'B', 'online'],
  ]),
  person(
    'p26',
    'The phone moves an appointment to tomorrow, then the computer still rings for today and is dismissed',
    "It is planned for tomorrow at 10, and it rings then: only today's bell was dismissed.",
    [
      ['14:00', 'B', 'offline'],
      ['14:05', 'B', 'schedule', 'Call Anna', 1, '10:00'],
      ['15:01', 'A', 'dismiss', 'Call Anna'],
      ['15:30', 'B', 'online'],
    ],
    {
      before: [['schedule', 'Call Anna', 1, '15:00']],
      fine: [['task Call Anna', 'remind']],
      checks: (see) => [
        ['it rings tomorrow at 10', see('task Call Anna').remind === 'day 1 10:00'],
      ],
    },
  ),
  person('p28', 'A break is taken on each device', 'Two breaks, 25 minutes together.', [
    ['09:00', 'B', 'offline'],
    ['11:00', 'B', 'pause', 15],
    ['14:00', 'A', 'pause', 10],
    ['15:00', 'B', 'online'],
  ]),
  person('p29', 'Each device changes other settings', 'All three settings are changed.', [
    ['09:00', 'B', 'offline'],
    ['09:10', 'B', 'setting', 'misc', { isDisableAnimations: true }],
    ['09:11', 'B', 'setting', 'tasks', { isAutoMarkParentAsDone: true }],
    ['09:20', 'A', 'setting', 'misc', { isMinimizeToTray: true }],
    ['10:00', 'B', 'online'],
  ]),
  person(
    'p31',
    'The phone copies a task with its subtasks while the computer renames one of them',
    'The copy has both subtasks as the phone saw them. The original has the new name.',
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'A', 'rename', 'Make table', 'Make chart'],
      ['09:10', 'B', 'copy', 'Budget', 'Budget copy'],
      ['10:00', 'B', 'online'],
    ],
    {
      fine: [[/^task "Make /, '*']],
      checks: (see) => [
        [
          'the copy has the subtask',
          see('task "Make table" in Work').parent === 'Budget copy',
        ],
      ],
    },
  ),
  person(
    'p32',
    'A subtask moves to another task while the phone works on it',
    'It is under the other task, with the 40 minutes.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'work', 'Van', 40],
      ['09:20', 'A', 'moveSub', 'Van', 'Paint fence'],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p33',
    'Thirty lines are pasted as tasks on the computer while the phone adds five',
    'All 35 are there, each once.',
    [
      ['09:00', 'B', 'offline'],
      ...range(5, (n) => [`09:0${n}`, 'B', 'add', `Phone ${n}`, 'Home']),
      ['09:10', 'A', 'paste', 'Home', range(30, (n) => `Line ${n}`)],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p35',
    'The computer renames a tag while the phone gives it to three tasks',
    'All three have the tag, under its new name.',
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'A', 'editTag', 'errand', { title: 'shopping' }],
      ['09:10', 'B', 'tag', 'Groceries', 'errand'],
      ['09:11', 'B', 'tag', 'Paint fence', 'errand'],
      ['09:12', 'B', 'tag', 'Seeds', 'errand'],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p36',
    'The computer deletes a tag that the phone gives to one more task',
    'The tag is gone everywhere, or it is back. Both are fine. The tasks are all there and otherwise as before.',
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'tag', 'Groceries', 'errand'],
      ['09:06', 'B', 'notes', 'Groceries', 'milk, bread'],
      ['09:10', 'A', 'removeTag', 'errand'],
      ['10:00', 'B', 'online'],
    ],
    {
      fine: [
        ['tag errand', '*'],
        [/^task (Groceries|Fix bike)$/, 'tags'],
      ],
    },
  ),
  person(
    'p37',
    'The computer corrects a habit for yesterday and sets a goal, the phone counts today',
    'Yesterday 5, today 3, and the goal is 8.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'count', 'Water', 3],
      ['09:20', 'A', 'setCount', 'Water', -1, 5],
      ['09:21', 'A', 'editHabit', 'Water', { streakMinValue: 8, isTrackStreaks: true }],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p38',
    'A habit to avoid is started, and nothing happens for two days',
    'It began on the first day, on every device.',
    [
      [
        '09:00',
        'A',
        'habit',
        'No sweets',
        { streakDirection: 'avoid', isTrackStreaks: true, streakMinValue: 1 },
      ],
      ['09:10', 'B', 'add', 'Eggs', 'Home'],
      ['+1 09:00', 'A', 'done', 'Eggs'],
      ['+2 09:00', 'B', 'work', 'Report', 5],
    ],
    {
      checks: (see) => [
        ['the start of the habit is there', see('habit No sweets').count === 'day 0: 0'],
      ],
    },
  ),
  person(
    'p39',
    "The computer counts focus time and rates the day while the phone writes the day's note",
    'Focus time, rating and note are all there.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'focus', 25],
      ['18:00', 'B', 'evaluate', { notes: 'slept badly' }],
      ['18:10', 'A', 'evaluate', { impactOfWork: 3 }],
      ['19:00', 'B', 'online'],
    ],
  ),
  person(
    'p40',
    "Yesterday's time is corrected on the computer while the phone adds today's",
    'Yesterday 60 minutes, today 20.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'work', 'Report', 20],
      ['09:20', 'A', 'setTime', 'Report', -1, 60],
      ['10:00', 'B', 'online'],
    ],
    { before: [['work', 'Report', 45]] },
  ),
  person(
    'p41',
    'The computer finishes the day after the phone un-ticked one of the tasks',
    'The un-ticked task is open in the list, or done in the archive. Both are fine, but it is only in one place. The other one is in the archive.',
    [
      ['17:00', 'B', 'offline'],
      ['17:50', 'B', 'undone', 'Slides'],
      ['18:00', 'A', 'finishDay'],
      ['18:30', 'B', 'online'],
    ],
    {
      before: [['done', 'Slides', 'Fix bike']],
      fine: [['task Slides', 'place,isDone,due']],
      checks: (see) => [
        [
          'open in the list or done in the archive',
          ['list,false', 'archive,true'].includes(
            `${see('task Slides').place},${see('task Slides').isDone}`,
          ),
        ],
      ],
    },
  ),
  person(
    'p44',
    'The phone takes an idea out of the backlog and plans it while the computer renames it',
    'It is in the list for today, with the new name.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'toList', 'Old idea'],
      ['09:11', 'B', 'plan', 'Old idea', 0],
      ['09:20', 'A', 'rename', 'Old idea', 'Good idea'],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p45',
    'The phone deletes a task while the computer adds a subtask to it',
    'All of it is gone, or the task is there with the new subtask. Both are fine. Not fine: a subtask that nobody can find.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'remove', 'Move house'],
      ['09:20', 'A', 'sub', 'Insurance', 'Move house'],
      ['10:00', 'B', 'online'],
    ],
    {
      fine: [[/^task (Move house|Insurance|Boxes|Van)$/, '*']],
      checks: (see) =>
        ['Insurance', 'Boxes', 'Van'].map((t) => [
          `${t} is gone or can be found`,
          isSomewhere(see, t),
        ]),
    },
  ),
  person(
    'p46',
    'The day is set to begin at four, and somebody works until half past one on the phone',
    "The night's 30 minutes count for the day before.",
    [
      [
        '09:00',
        'A',
        'setting',
        'misc',
        { startOfNextDay: 4, startOfNextDayTime: '04:00' },
      ],
      ['20:00', 'A', 'work', 'Report', 15],
      ['+1 01:30', 'B', 'work', 'Report', 30],
      ['+1 09:00', 'A', 'work', 'Report', 5],
    ],
    {
      checks: (see) => [
        [
          '45 minutes on the first day',
          see('task Report').time === 'day 0: 45, day 1: 5',
        ],
      ],
    },
  ),
  person(
    'p47',
    'The computer loses power while time is being tracked',
    'What was typed is there. Of the 30 minutes at most ten are missing.',
    [
      ['09:00', 'A', 'start', 'Report'],
      ['09:10', 'A', 'rename', 'Seeds', 'Seeds 1'],
      ['09:20', 'A', 'rename', 'Seeds', 'Seeds 2'],
      ['09:30', 'A', 'add', 'Battery', 'Home'],
      ['09:31', 'A', 'kill'],
      ['10:00', 'B', 'done', 'Groceries'],
      ['11:00', 'A', 'open'],
    ],
    {
      fine: [['task Report', 'time']],
      checks: (see) => {
        const minutes = Number(/: (\d+)$/.exec(see('task Report').time ?? '')?.[1] ?? 0);
        return [[`20 to 32 minutes, not ${minutes}`, minutes >= 20 && minutes <= 32]];
      },
    },
  ),
  person(
    'p48',
    'A task in the archive is renamed on the phone while the computer brings it back',
    'It is back in the list, with the new name and its subtask.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'renameArchived', 'Taxes', 'Taxes 2025'],
      ['09:20', 'A', 'restore', 'Taxes'],
      ['10:00', 'B', 'online'],
    ],
  ),
  person(
    'p49',
    'Two devices side by side, both online, change the same task again and again',
    'Everything is as it was done last.',
    [
      ['09:00', 'A', 'rename', 'Report', 'Report a'],
      ['09:01', 'B', 'done', 'Report'],
      ['09:02', 'A', 'undone', 'Report'],
      ['09:03', 'B', 'plan', 'Report', 2],
      ['09:04', 'A', 'tag', 'Report', 'urgent'],
      ['09:05', 'B', 'rename', 'Report', 'Report b'],
      ['09:06', 'A', 'move', 'Report', 'Home'],
      ['09:07', 'B', 'sub', 'Outline', 'Report'],
      ['09:08', 'A', 'toMain', 'Outline'],
      ['09:09', 'B', 'toSub', 'Outline', 'Groceries'],
      ['09:10', 'A', 'remove', 'Outline'],
      ['09:11', 'A', 'undoRemove'],
      ['09:12', 'B', 'done', 'Outline'],
    ],
  ),

  // ------------------------------------------------------------ with an assistant
  assistant(
    'a01',
    'The assistant makes 40 tasks from the notes of a meeting while the phone adds three and the computer tracks time',
    'All 43 are there, each once, and 25 minutes on the report.',
    [
      ['09:00', 'B', 'offline'],
      ['09:00', 'A', 'start', 'Report'],
      ...range(3, (n) => [`09:0${n}`, 'B', 'add', `Phone ${n}`, 'Home']),
      [
        '09:10',
        'M',
        'batch',
        range(40, (n) => [
          'api',
          'POST',
          '/tasks',
          {
            title: `Point ${n}`,
            projectId: '$id:Work',
            ...(n % 4 ? {} : { dueDay: '$day2' }),
          },
          `Point ${n}`,
        ]),
      ],
      ['09:25', 'A', 'stop'],
      ['10:00', 'B', 'online'],
    ],
  ),
  assistant(
    'a02',
    'The assistant plans the week while somebody finishes and moves things on the phone',
    'What was finished stays finished. The task that the person moved last is where the person put it, all others where the assistant put them.',
    [
      ['08:40', 'B', 'offline'],
      ['08:50', 'B', 'done', 'Groceries'],
      [
        '09:00',
        'M',
        'batch',
        [
          'Report',
          'Call Anna',
          'Slides',
          'Old idea',
          'Groceries',
          'Fix bike',
          'Paint fence',
          'Seeds',
          'Budget',
        ].map((t, i) => [
          'api',
          'PATCH',
          `/tasks/{${t}}`,
          { dueDay: `$day${1 + (i % 4)}` },
        ]),
      ],
      ['09:20', 'B', 'plan', 'Seeds', 6],
      ['10:00', 'B', 'online'],
    ],
    { fine: [['task Groceries', 'due']] },
  ),
  assistant(
    'a03',
    'The assistant moves six tasks into a new project while the phone works on them',
    "All six are in the new project, with the phone's time and new name.",
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'work', 'Fix bike', 35],
      ['09:06', 'B', 'rename', 'Paint fence', 'Paint fence green'],
      ['09:07', 'B', 'done', 'Boxes'],
      [
        '09:10',
        'M',
        'batch',
        [
          ['project', 'Spring'],
          ...[
            'Fix bike',
            'Paint fence',
            'Groceries',
            'Move house',
            'Seeds',
            'Slides',
          ].map((t) => ['api', 'PATCH', `/tasks/{${t}}`, { projectId: '$id:Spring' }]),
        ],
      ],
      ['10:00', 'B', 'online'],
    ],
  ),
  assistant(
    'a04',
    'The assistant archives six finished tasks while the phone adds notes to one and un-ticks another',
    'The notes are on the archived task. The un-ticked one is open in the list or done in the archive, both are fine.',
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'notes', 'Report', 'sent to Ben'],
      ['09:06', 'B', 'undone', 'Seeds'],
      [
        '09:10',
        'M',
        'batch',
        ['Report', 'Slides', 'Groceries', 'Fix bike', 'Paint fence', 'Seeds'].map((t) => [
          'api',
          'POST',
          `/tasks/{${t}}/archive`,
        ]),
      ],
      ['10:00', 'B', 'online'],
    ],
    {
      before: [
        ['done', 'Report', 'Slides', 'Groceries', 'Fix bike', 'Paint fence', 'Seeds'],
      ],
      fine: [['task Seeds', 'place,isDone,due']],
      checks: (see) => [
        [
          'Seeds open in the list or done in the archive',
          ['list,false', 'archive,true'].includes(
            `${see('task Seeds').place},${see('task Seeds').isDone}`,
          ),
        ],
      ],
    },
  ),
  assistant(
    'a06',
    'The assistant splits a task into six subtasks while the computer tracks time on it without a network',
    'The six are there. The 40 minutes are on the task or on one of its subtasks, not lost and not doubled.',
    [
      ['08:55', 'A', 'offline'],
      ['09:00', 'A', 'start', 'Report'],
      [
        '09:20',
        'M',
        'batch',
        range(6, (n) => [
          'api',
          'POST',
          '/tasks',
          { title: `Part ${n}`, parentId: '$id:Report' },
          `Part ${n}`,
        ]),
      ],
      ['09:40', 'A', 'stop'],
      ['10:00', 'A', 'online'],
    ],
    {
      fine: [[/^task (Report|Part \d)$/, 'time,due,estimate']],
      checks: (see) => {
        const sum = (t) => Number(/: (\d+)$/.exec(see(`task ${t}`).time ?? '')?.[1] ?? 0);
        const minutes = Math.max(
          sum('Report'),
          range(6, (n) => sum(`Part ${n}`)).reduce((a, b) => a + b, 0),
        );
        return [[`40 minutes, not ${minutes}`, Math.abs(minutes - 40) <= 1]];
      },
    },
  ),
  assistant(
    'a07',
    'The assistant deletes two doubled tasks, and the phone works on one of them afterwards',
    'The one that was worked on is gone, or it is back with its 10 minutes. Both are fine. The other is gone.',
    [
      ['09:00', 'B', 'offline'],
      [
        '09:10',
        'M',
        'batch',
        [
          ['api', 'DELETE', '/tasks/{Milk 2}'],
          ['api', 'DELETE', '/tasks/{Milk 3}'],
        ],
      ],
      ['09:30', 'B', 'work', 'Milk 2', 10],
      ['10:00', 'B', 'online'],
    ],
    {
      before: [
        ['add', 'Milk', 'Home'],
        ['add', 'Milk 2', 'Home'],
        ['add', 'Milk 3', 'Home'],
      ],
      fine: [['task Milk 2', '*']],
      checks: (see) => [
        [
          'gone, or back with its time',
          !see.has('task Milk 2') ||
            (see('task Milk 2').time === 'day 0: 10' && isSomewhere(see, 'Milk 2')),
        ],
      ],
    },
  ),
  assistant(
    'a08',
    'The assistant gives ten tasks a tag while the phone gives two of them another one',
    "All ten have the assistant's tag, and the two have both.",
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'tag', 'Groceries', 'errand'],
      ['09:06', 'B', 'tag', 'Seeds', 'errand'],
      [
        '09:10',
        'M',
        'batch',
        [
          'Report',
          'Slides',
          'Old idea',
          'Groceries',
          'Paint fence',
          'Move house',
          'Seeds',
          'Budget',
          'Call Anna',
          'Fix bike',
        ].map((t) => ['tag', t, 'urgent']),
      ],
      ['10:00', 'B', 'online'],
    ],
  ),
  assistant(
    'a10',
    'The assistant makes a task repeat every day and changes it, while the phone finishes the next copy',
    'One copy a day. The finished one is done, the later one has the new title.',
    [
      ['09:00', 'M', 'repeat', 'daily seeds', 'Seeds'],
      ['20:00', 'B', 'close'],
      ['20:01', 'B', 'offline'],
      ['+1 07:00', 'B', 'open'],
      ['+1 07:05', 'B', 'done', 'daily seeds@0'],
      ['+1 08:00', 'M', 'editRepeat', 'daily seeds', { title: 'Water the seeds' }],
      ['+1 09:00', 'B', 'online'],
      ['+2 09:00', 'B', 'work', 'Report', 10],
    ],
  ),
  assistant(
    'a12',
    'The assistant brings an old task back and adds to it while phone and computer go on',
    'The task is back with its old subtask, its old time and the two new subtasks. The other changes are there too.',
    [
      ['09:00', 'B', 'offline'],
      [
        '09:10',
        'M',
        'batch',
        [
          ['api', 'POST', '/tasks/{Taxes}/restore'],
          [
            'api',
            'POST',
            '/tasks',
            { title: 'Call the office', parentId: '$id:Taxes' },
            'Call the office',
          ],
          ['api', 'POST', '/tasks', { title: 'Scan', parentId: '$id:Taxes' }, 'Scan'],
        ],
      ],
      ['09:20', 'B', 'done', 'Groceries'],
      ['09:30', 'A', 'work', 'Scan', 15],
      ['10:00', 'B', 'online'],
      ['+1 09:00', 'B', 'done', 'Scan'],
    ],
  ),
  assistant(
    'a13',
    'The assistant makes 100 tasks at once, changes 40 and archives 30, while the phone is offline for two days',
    "All 100 are where they belong, and the phone's own changes are there.",
    [
      ['09:00', 'B', 'offline'],
      [
        '09:10',
        'M',
        'batch',
        range(100, (n) => [
          'api',
          'POST',
          '/tasks',
          { title: `Item ${n}`, projectId: '$id:Home' },
          `Item ${n}`,
        ]),
      ],
      [
        '09:20',
        'M',
        'batch',
        range(40, (n) => [
          'api',
          'PATCH',
          `/tasks/{Item ${n}}`,
          {
            title: `Item ${n}, checked`,
            ...(n <= 30 ? { isDone: true } : { timeEstimate: 1_200_000 }),
          },
        ]),
      ],
      [
        '09:30',
        'M',
        'batch',
        range(30, (n) => ['api', 'POST', `/tasks/{Item ${n}}/archive`]),
      ],
      ['12:00', 'B', 'add', 'Phone 1', 'Home'],
      ['+1 10:00', 'B', 'work', 'Paint fence', 45],
      ['+1 11:00', 'A', 'done', 'Item 50'],
      ['+1 18:00', 'B', 'done', 'Paint fence'],
      ['+2 09:00', 'B', 'online'],
    ],
  ),
  assistant(
    'a14',
    "The assistant fills in yesterday's time for five tasks while two people's devices track today's",
    "Yesterday's and today's times are all there.",
    [
      ['09:00', 'B', 'offline'],
      ['09:05', 'B', 'work', 'Report', 20],
      ['09:06', 'B', 'work', 'Fix bike', 10],
      [
        '09:10',
        'M',
        'batch',
        ['Report', 'Fix bike', 'Slides', 'Seeds', 'Groceries'].map((t, i) => [
          'api',
          'POST',
          `/tasks/{${t}}/time`,
          { duration: (i + 1) * 600_000, date: '$day-1' },
        ]),
      ],
      ['09:15', 'A', 'work', 'Report', 15],
      ['10:00', 'B', 'online'],
    ],
  ),
  assistant(
    'a15',
    'The assistant changes something every two minutes while the computer tracks time, everybody online',
    'All changes are there, and 30 minutes on the slides.',
    [
      ['09:00', 'A', 'start', 'Slides'],
      ...range(14, (n) => [
        `09:${String(n * 2).padStart(2, '0')}`,
        'M',
        'api',
        ...(n % 2
          ? [
              'POST',
              '/tasks',
              { title: `Found ${n}`, projectId: '$id:Work' },
              `Found ${n}`,
            ]
          : ['PATCH', '/tasks/{Report}', { notes: `version ${n}` }]),
      ]),
      ['09:29', 'M', 'api', 'PATCH', '/tasks/{Slides}', { notes: 'ten pages' }],
      ['09:30', 'A', 'stop'],
    ],
  ),
];
