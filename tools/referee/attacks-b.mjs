// Scenes to break way B with, made from the cases that a fresh agent found by reading its
// code. The right result was written down before any way played them. Same form as days.mjs.
const scene = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'attack',
  line,
  right,
  steps,
  ...more,
});
export const DAYS = [
  scene(
    'b01',
    "Yesterday's time is corrected on the computer without a network, the phone works on the same task today",
    'Yesterday the corrected 20 minutes, today the 60.',
    [
      ['09:00', 'A', 'work', 'Report', 30],
      ['+1 09:00', 'A', 'offline'],
      ['+1 09:30', 'B', 'work', 'Report', 60],
      ['+1 10:00', 'A', 'setTime', 'Report', -1, 20],
      ['+1 11:00', 'A', 'online'],
    ],
    {
      checks: (see) => [
        ['both times', see('task Report').time === 'day 0: 20, day 1: 60'],
      ],
    },
  ),
  scene(
    'b02',
    'The computer rescues a task out of a project, the phone deletes the project afterwards without having seen that',
    'The rescued task is where it was put.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'A', 'move', 'Seeds', 'Home'],
      ['09:30', 'B', 'removeProject', 'Garden'],
      ['10:00', 'B', 'online'],
    ],
  ),
  scene(
    'b03',
    'As before, but the project is deleted first and the task is moved afterwards',
    'The rescued task is where it was put.',
    [
      ['09:00', 'A', 'offline'],
      ['09:10', 'B', 'removeProject', 'Garden'],
      ['09:30', 'A', 'move', 'Seeds', 'Home'],
      ['10:00', 'A', 'online'],
    ],
    // On one device it can't be moved any more. What counts is what somebody did last.
    {
      checks: (see) => [['the task is in Home', see('task Seeds')?.project === 'Home']],
      fine: [['task Seeds', '*']],
    },
  ),
  scene(
    'b04',
    'The phone makes a subtask a task of its own, the computer deletes the old parent without having seen that',
    'The task is in the list.',
    [
      ['09:00', 'A', 'offline'],
      ['09:10', 'B', 'toMain', 'Van'],
      ['09:30', 'A', 'remove', 'Move house'],
      ['10:00', 'A', 'online'],
    ],
  ),
  scene(
    'b05',
    'The phone finishes the day, the computer attached a link and corrected the time without a network',
    'It is in the archive, with the link and 20 minutes.',
    [
      ['09:00', 'A', 'work', 'Report', 30],
      ['12:00', 'A', 'offline'],
      ['12:10', 'A', 'link', 'Report', 'draft'],
      ['12:20', 'A', 'setTime', 'Report', 0, 20],
      ['17:00', 'B', 'done', 'Report'],
      ['17:05', 'B', 'finishDay'],
      ['19:00', 'A', 'online'],
    ],
  ),
  scene(
    'b06',
    'The phone puts a finished task away. The computer reopened it later and works on it, without having seen that',
    'It is open and in the list, with the 25 minutes. Whoever opens a task again wants to see it.',
    [
      ['09:00', 'A', 'done', 'Report'],
      ['10:00', 'A', 'offline'],
      ['13:00', 'B', 'finishDay'],
      ['14:00', 'A', 'undone', 'Report'],
      ['14:10', 'A', 'work', 'Report', 25],
      ['15:00', 'A', 'online'],
    ],
    {
      checks: (see) => [
        ['open in the list', see('task Report')?.place === 'list'],
        ['not done', see('task Report')?.isDone === false],
      ],
      fine: [['task Report', 'place,isDone,due,time']],
    },
  ),
  scene(
    'b07',
    'Five tasks are deleted at once, and later the phone writes notes in the first of them without having seen that',
    'The four others are gone. The first may be back, with its notes, or gone.',
    [
      ['09:00', 'B', 'offline'],
      [
        '09:10',
        'A',
        'remove',
        'Groceries',
        'Paint fence',
        'Fix bike',
        'Slides',
        'Call Anna',
      ],
      ['10:00', 'B', 'notes', 'Groceries', 'milk and bread'],
      ['11:00', 'B', 'online'],
    ],
    { fine: [['task Groceries', '*']] },
  ),
  scene(
    'b08',
    'The computer deletes a task by mistake and takes that back. The phone wrote new notes in it before',
    'It is there, with the new notes.',
    [
      ['09:00', 'A', 'offline'],
      ['09:10', 'B', 'notes', 'Report', 'five pages'],
      ['09:30', 'A', 'remove', 'Report'],
      ['09:31', 'A', 'undoRemove'],
      ['10:00', 'A', 'online'],
    ],
    {
      checks: (see) => [['the notes', see('task Report')?.notes === 'five pages']],
    },
  ),
  scene(
    'b09',
    'The computer makes a folder and puts two projects in, the phone puts a project into another folder',
    'Both folders are there, with their projects.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'A', 'folder', 'Private'],
      ['09:11', 'A', 'toFolder', 'Home', 'Private'],
      ['10:00', 'B', 'toFolder', 'Work', 'Business'],
      ['11:00', 'B', 'online'],
    ],
    { before: [['folder', 'Business']] },
  ),
  scene(
    'b10',
    'The computer deletes a task, and the phone tracked an hour on its subtask before',
    'Two results are fine: all gone, or all there with the hour.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'work', 'Boxes', 60],
      ['11:00', 'A', 'remove', 'Move house'],
      ['12:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        [
          'all or nothing',
          ['Move house', 'Boxes', 'Van'].every((n) => !see.has(`task ${n}`)) ||
            (see('task Boxes')?.time === 'day 0: 60' && see.has('task Van')),
        ],
      ],
      fine: [[/^task (Move house|Boxes|Van)$/, '*']],
    },
  ),
  scene(
    'b11',
    'Glasses of water: the same number is typed on both devices, for yesterday',
    'Eight, not sixteen.',
    [
      ['+1 09:00', 'B', 'offline'],
      ['+1 09:10', 'A', 'setCount', 'Water', -1, 8],
      ['+1 09:20', 'B', 'setCount', 'Water', -1, 8],
      ['+1 10:00', 'B', 'online'],
    ],
  ),
  scene(
    'b12',
    'The phone was off for a week. It is opened, and a new task is added at once and the app closed again',
    'The new task is there.',
    [
      ['09:00', 'B', 'close'],
      ...Array.from({ length: 6 }, (_, day) => [
        [`+${day} 10:00`, 'A', 'add', `Job ${day}`, 'Work'],
        [`+${day} 11:00`, 'A', 'work', 'Report', 10],
        [`+${day} 12:00`, 'A', 'done', `Job ${day}`],
      ]).flat(),
      ['+6 09:00', 'B', 'open'],
      ['+6 09:00', 'B', 'add', 'Ring Paul', 'Home'],
      ['+6 09:01', 'B', 'kill'],
      ['+6 12:00', 'B', 'open'],
    ],
  ),
  scene(
    'b13',
    'Both count glasses of water and rename the same task, the phone without a network',
    'Four glasses, and the later title.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'count', 'Water', 3],
      ['09:20', 'B', 'rename', 'Report', 'Report 2'],
      ['09:30', 'A', 'count', 'Water', 1],
      ['10:00', 'A', 'rename', 'Report', 'Final report'],
      ['11:00', 'B', 'online'],
    ],
    {
      checks: (see) => [['four glasses', see('habit Water').count === 'day 0: 4']],
    },
  ),
];
