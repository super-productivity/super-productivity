// The attack on field sync after its repairs: 5 of the 13 scenes, from the cases of a fresh
// agent, in its order. The other 8 are in account.mjs, y03 to y18. The numbers are the agent's.
// The right result was written down before any way played them. How they were picked:
// referee-faults.md. Same form as days.mjs.
const scene = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'attack',
  line,
  right,
  steps,
  ...more,
});
const moved = (see) =>
  see('task Call Anna').due === 'day 1 10:00' &&
  see('task Call Anna').remind === 'day 1 10:00';
export const DAYS = [
  // Case 1
  scene(
    'x01',
    'The phone moves an appointment to tomorrow, the computer rings for today later and is snoozed, without having seen that',
    'Tomorrow at ten, and it rings then. Or today at half past nine with the snoozed bell.',
    [
      ['08:50', 'B', 'offline'],
      ['09:00', 'B', 'schedule', 'Call Anna', 1, '10:00'],
      ['09:31', 'A', 'snooze', 'Call Anna', 10],
      ['10:00', 'B', 'online'],
    ],
    {
      before: [['schedule', 'Call Anna', 1, '09:30']],
      checks: (see) => [
        [
          'one of the two',
          moved(see) ||
            (see('task Call Anna').due === 'day 0 09:30' &&
              see('task Call Anna').remind === 'day 0 09:41'),
        ],
      ],
      fine: [['task Call Anna', 'due,remind']],
    },
  ),
  // Case 1, the variant that it names
  scene(
    'x01b',
    'The phone moves an appointment to tomorrow, the computer lets it ring ten minutes earlier later, without having seen that',
    'Tomorrow at ten, with a bell. Or today at half past nine, and it rings at twenty past.',
    [
      ['08:50', 'B', 'offline'],
      ['09:00', 'B', 'schedule', 'Call Anna', 1, '10:00'],
      ['09:05', 'A', 'ringEarlier', 'Call Anna', 'm10'],
      ['10:00', 'B', 'online'],
    ],
    {
      before: [['schedule', 'Call Anna', 1, '09:30']],
      checks: (see) => [
        [
          'one of the two',
          moved(see) ||
            (see('task Call Anna').due === 'day 1 10:00' &&
              see('task Call Anna').remind === 'day 1 09:50') ||
            (see('task Call Anna').due === 'day 0 09:30' &&
              see('task Call Anna').remind === 'day 0 09:20'),
        ],
      ],
      fine: [['task Call Anna', 'due,remind']],
    },
  ),
  // Case 2
  scene(
    'x02',
    'The phone moves a deadline to Friday, the computer rings for the old one later and the window is closed, without having seen that',
    "The deadline is on the new day: only today's bell was closed.",
    [
      ['08:50', 'B', 'offline'],
      ['09:00', 'B', 'deadline', 'Report', 4],
      ['09:31', 'A', 'closeDeadlineBell', 'Report'],
      ['10:00', 'B', 'online'],
    ],
    { before: [['deadlineWithBell', 'Report', 1, '09:30']] },
  ),
  // Case 5
  scene(
    'x05',
    'The only subtask of a task is deleted on both devices, both without a network',
    'The task has the two hours of the subtask, once.',
    [
      ['09:00', 'A', 'offline'],
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'remove', 'Milk run'],
      ['09:20', 'A', 'remove', 'Milk run'],
      ['10:00', 'A', 'online'],
      ['10:10', 'B', 'online'],
    ],
    {
      before: [
        ['sub', 'Milk run', 'Groceries'],
        ['work', 'Milk run', 120],
      ],
    },
  ),
  // Case 11
  scene(
    'x11',
    'The archive is compressed on both devices, the phone without a network',
    'Every task in it has its time once.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'A', 'compressArchive'],
      ['09:20', 'B', 'compressArchive'],
      ['10:00', 'B', 'online'],
      ['11:00', 'A', 'work', 'Report', 5],
    ],
  ),
];
