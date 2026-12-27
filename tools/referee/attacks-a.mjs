// Scenes to break way A, today's sync, with. Made from the cases that a fresh agent found by
// reading its code, in the agent's order. The right result was written down before any way
// played them. How they were picked: referee-faults.md. Same form as days.mjs.
const scene = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'attack',
  line,
  right,
  steps,
  ...more,
});
export const DAYS = [
  // case 2
  scene(
    'c01',
    'The phone plans a task for the afternoon with a bell, the computer renames it later without having seen that',
    'The new name, and it rings at three.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'B', 'schedule', 'Report', 0, '15:00'],
      ['10:05', 'A', 'rename', 'Report', 'Report for Anna'],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 2, with another change that the agent names there
  scene(
    'c02',
    'The phone attaches a link to a task, the computer renames it later without having seen that',
    'The new name, and the link.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'B', 'link', 'Report', 'draft'],
      ['10:05', 'A', 'rename', 'Report', 'Report for Anna'],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 3
  scene(
    'c03',
    'The computer finishes a task, the phone gives it a deadline later without having seen that',
    'It is done, and has the deadline.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'done', 'Report'],
      ['10:05', 'B', 'deadline', 'Report', 3],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 4
  scene(
    'c04',
    'The computer finishes a subtask, the phone moves it to the top later without having seen that',
    'It is done.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'done', 'Make table'],
      ['10:05', 'B', 'subToTop', 'Make table'],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 5
  scene(
    'c05',
    'The phone puts a task into the backlog, the computer renames it later without having seen that',
    'It is in the backlog, with the new name.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'B', 'toBacklog', 'Report'],
      ['10:05', 'A', 'rename', 'Report', 'Report for Anna'],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 6
  scene(
    'c06',
    'The computer adds a task to a project and sorts the list, the phone sorts it later without having seen that',
    'The new task is in the list.',
    [
      ['09:00', 'B', 'offline'],
      ['09:59', 'A', 'add', 'Invoice', 'Work'],
      ['10:00', 'A', 'drag', 'Slides'],
      ['10:05', 'B', 'drag', 'Call Anna'],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 7
  scene(
    'c07',
    'The computer renames a project, the phone sorts its list later without having seen that',
    'The project has the new name.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'editProject', 'Work', { title: 'Office' }],
      ['10:05', 'B', 'drag', 'Call Anna'],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 11
  scene(
    'c08',
    'The computer deletes a task, the phone puts another task under it without having seen that',
    'The other task is still there, wherever it is: nobody deleted it.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'remove', 'Paint fence'],
      ['10:05', 'B', 'toSub', 'Fix bike', 'Paint fence'],
      ['11:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        [
          'the other task can be found',
          see.has('task Fix bike') && see('task Fix bike').place !== 'NOWHERE',
        ],
      ],
      // Under the deleted task, if that came back for it, is fine as well.
      fine: [
        ['task Fix bike', 'place,parent,due,tags'],
        ['task Paint fence', '*'],
      ],
    },
  ),
  // case 14, renamed
  scene(
    'c09',
    'The computer renames a folder in the menu, the phone drags a project into another folder later without having seen that',
    'The folder has the new name, and the project is where it was dragged.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'renameFolder', 'Private', 'Family'],
      ['10:05', 'B', 'toFolder', 'Work', 'Business'],
      ['11:00', 'B', 'online'],
    ],
    {
      before: [
        ['folder', 'Business'],
        ['folder', 'Private'],
      ],
    },
  ),
  // case 14, deleted
  scene(
    'c10',
    'The computer deletes a folder in the menu, the phone drags a project into another folder later without having seen that',
    'The folder is gone, and the project is where it was dragged.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'removeFolder', 'Private'],
      ['10:05', 'B', 'toFolder', 'Work', 'Business'],
      ['11:00', 'B', 'online'],
    ],
    {
      before: [
        ['folder', 'Business'],
        ['folder', 'Private'],
      ],
    },
  ),
  // case 15
  scene(
    'c11',
    'The computer gives a task a deadline and plans it for a day, the phone gives it another deadline later without having seen that',
    "The phone's deadline, and the planned day.",
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'A', 'deadline', 'Report', 5],
      ['10:01', 'A', 'plan', 'Report', 3],
      ['10:05', 'B', 'deadline', 'Report', 4],
      ['11:00', 'B', 'online'],
    ],
  ),
  // case 17
  scene(
    'c12',
    'The phone deletes a series, the computer changes it later without having seen that',
    'Two results are fine: it is gone everywhere, or it is there everywhere with the change.',
    [
      ['09:00', 'B', 'offline'],
      ['10:00', 'B', 'removeRepeat', 'plants'],
      ['10:05', 'A', 'editRepeat', 'plants', { title: 'Water all plants' }],
      ['11:00', 'B', 'online'],
    ],
    {
      before: [['repeat', 'plants', 'Seeds', { repeatEvery: 3, quickSetting: 'CUSTOM' }]],
      checks: (see) => [
        [
          'gone, or changed',
          !see.has('series plants') || see('series plants').title === 'Water all plants',
        ],
      ],
      fine: [
        ['series plants', '*'],
        ['task Seeds', 'title,repeats'],
      ],
    },
  ),
  // case 18
  scene(
    'c13',
    'At one in the night the phone lets the day begin at four, and the computer renames a task of that day without having seen that',
    'The new name, the new start of the day, and sync goes on.',
    [
      ['09:00', 'A', 'plan', 'Report', 1],
      ['09:01', 'A', 'plan', 'Call Anna', 1],
      ['+1 00:30', 'B', 'offline'],
      [
        '+1 01:00',
        'B',
        'setting',
        'misc',
        { startOfNextDay: 4, startOfNextDayTime: '04:00' },
      ],
      ['+1 01:10', 'A', 'rename', 'Report', 'Report for Anna'],
      ['+1 02:00', 'B', 'online'],
      ['+1 09:00', 'A', 'add', 'Invoice', 'Work'],
      ['+1 09:10', 'B', 'add', 'Stamps', 'Home'],
    ],
    { fine: [[/^task (Report|Call Anna|Slides)$/, 'due']] },
  ),
];
