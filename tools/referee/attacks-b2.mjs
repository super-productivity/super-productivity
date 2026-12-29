// The second attack on way B, after its repairs: 7 of the 13 scenes, from the cases of a fresh
// agent, in its order. The other 6 need passwords, accounts or an exact moment and are in
// account.mjs, w06 to w17. The numbers are the agent's. The right result was written down
// before any way played them. How they were picked: referee-faults.md.
const scene = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'attack',
  line,
  right,
  steps,
  ...more,
});
export const DAYS = [
  // Case 1, the second variant it names. The first is b01.
  scene(
    'd01',
    "Both devices type a task's time for the same day, and the one that typed first syncs last",
    '45 minutes, what was typed last.',
    [
      ['09:00', 'A', 'work', 'Report', 30],
      ['10:00', 'B', 'offline'],
      ['10:10', 'B', 'setTime', 'Report', 0, 20],
      ['10:20', 'A', 'setTime', 'Report', 0, 45],
      ['11:00', 'B', 'online'],
    ],
  ),
  // Case 2, with the folder only opened or closed. Dragged is b09.
  scene(
    'd02',
    'The computer makes a folder and puts two projects in, the phone only closes another folder later without having seen that',
    'The new folder is there, with its two projects.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'A', 'folder', 'Clients'],
      ['09:11', 'A', 'toFolder', 'Work', 'Clients'],
      ['09:12', 'A', 'toFolder', 'Garden', 'Clients'],
      ['10:00', 'B', 'toggleFolder', 'Business'],
      ['11:00', 'B', 'online'],
    ],
    {
      before: [
        ['folder', 'Business'],
        ['toFolder', 'Home', 'Business'],
      ],
    },
  ),
  // Case 3a
  scene(
    'd03',
    'The computer deletes a task with subtasks, the phone writes notes in a subtask later without having seen that',
    'The subtask is there with its notes, wherever it is: that was done last.',
    [
      ['08:00', 'B', 'offline'],
      ['09:00', 'A', 'remove', 'Move house'],
      ['10:00', 'B', 'notes', 'Boxes', 'twenty big ones'],
      ['11:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        [
          'the subtask with its notes',
          see('task Boxes').notes === 'twenty big ones' &&
            see('task Boxes').place !== 'NOWHERE',
        ],
      ],
      fine: [[/^task (Move house|Boxes|Van)$/, '*']],
    },
  ),
  // Case 3b
  scene(
    'd04',
    'The phone deletes a task with subtasks, the computer works two hours on a subtask later, and the phone syncs last',
    'The subtask is there with its two hours, wherever it is: that was done last.',
    [
      ['08:00', 'B', 'offline'],
      ['09:00', 'B', 'remove', 'Move house'],
      ['10:00', 'A', 'work', 'Boxes', 120],
      ['11:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        [
          'the subtask with its time',
          see('task Boxes').time === 'day 0: 120' &&
            see('task Boxes').place !== 'NOWHERE',
        ],
      ],
      fine: [[/^task (Move house|Boxes|Van)$/, '*']],
    },
  ),
  // Case 7
  scene(
    'd05',
    'The computer deletes a project, the phone works three hours on a task in it later and writes notes, without having seen that',
    'The task is there with its hours and notes, wherever it is.',
    [
      ['08:00', 'B', 'offline'],
      ['09:00', 'A', 'removeProject', 'Garden'],
      ['10:00', 'B', 'work', 'Seeds', 180],
      ['10:01', 'B', 'notes', 'Seeds', 'only the red ones'],
      ['11:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        [
          'the task with hours and notes',
          see('task Seeds').time === 'day 0: 180' &&
            see('task Seeds').notes === 'only the red ones' &&
            see('task Seeds').place !== 'NOWHERE',
        ],
      ],
      fine: [
        ['task Seeds', '*'],
        ['project Garden', '*'],
      ],
    },
  ),
  // Case 16
  scene(
    'd06',
    'The phone deletes three tasks at once, the computer writes notes in the second of them later, and the phone syncs last',
    'That one is there with its notes, the two others are gone.',
    [
      ['08:00', 'B', 'offline'],
      ['09:00', 'B', 'remove', 'Groceries', 'Paint fence', 'Fix bike'],
      ['10:00', 'A', 'notes', 'Paint fence', 'white, two tins'],
      ['11:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        [
          'the one with the notes',
          see('task Paint fence').notes === 'white, two tins' &&
            see('task Paint fence').place !== 'NOWHERE',
        ],
        ['the two others', !see.has('task Groceries') && !see.has('task Fix bike')],
      ],
      fine: [['task Paint fence', '*']],
    },
  ),
  // Case 19
  scene(
    'd07',
    'The phone renames the first column of a board, the computer renames the third later, and the phone syncs last',
    'Both columns have their new names.',
    [
      ['08:00', 'B', 'offline'],
      ['09:00', 'B', 'renameColumn', 'Kanban', 'Todo', 'Next'],
      ['10:00', 'A', 'renameColumn', 'Kanban', 'Done', 'Shipped'],
      ['11:00', 'B', 'online'],
    ],
    { before: [['board', 'Kanban', ['Todo', 'Doing', 'Done']]] },
  ),
];
