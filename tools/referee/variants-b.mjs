// The faults of way B that were repaired in cc6791ab8b, each in other forms than the scenes
// that its builder knew. Written before they were played. Same form as days.mjs. Those with
// passwords are in account.mjs, v1 to v4.
const scene = (id, line, right, steps, more = {}) => ({
  id,
  kind: 'attack',
  line,
  right,
  steps,
  ...more,
});
const avoid = { streakDirection: 'avoid', isTrackStreaks: true, streakMinValue: 1 };
export const DAYS = [
  // b11: a typed number
  scene(
    'v5a',
    'Glasses for yesterday: the computer types 8, the phone types 6 later without having seen that',
    'Six, the later one.',
    [
      ['+1 09:00', 'B', 'offline'],
      ['+1 09:10', 'A', 'setCount', 'Water', -1, 8],
      ['+1 09:20', 'B', 'setCount', 'Water', -1, 6],
      ['+1 10:00', 'B', 'online'],
    ],
  ),
  scene(
    'v5b',
    'Glasses for today: the computer types 8, the phone counts two more later without having seen that',
    'Ten.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'A', 'setCount', 'Water', 0, 8],
      ['09:20', 'B', 'count', 'Water', 2],
      ['10:00', 'B', 'online'],
    ],
  ),
  scene(
    'v5c',
    'Glasses for today: the phone counts two, the computer types 8 later without having seen that',
    'Eight: who types a number means all of them.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'count', 'Water', 2],
      ['09:20', 'A', 'setCount', 'Water', 0, 8],
      ['10:00', 'B', 'online'],
    ],
  ),
  // p38: the start of a habit to avoid
  scene(
    'v6a',
    'A habit to avoid is started on the phone without a network',
    'It began on the first day, on every device.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'habit', 'No sweets', avoid],
      ['09:20', 'A', 'done', 'Report'],
      ['12:00', 'B', 'online'],
      ['+2 09:00', 'A', 'work', 'Slides', 5],
    ],
    {
      checks: (see) => [['the start', see('habit No sweets').count === 'day 0: 0']],
    },
  ),
  scene(
    'v6b',
    'A habit to avoid is started, both slip once two days later, the phone without a network',
    'It began on the first day, and there are two slips.',
    [
      ['09:00', 'A', 'habit', 'No sweets', avoid],
      ['+2 09:00', 'B', 'offline'],
      ['+2 10:00', 'A', 'count', 'No sweets', 1],
      ['+2 11:00', 'B', 'count', 'No sweets', 1],
      ['+2 12:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        ['start and slips', see('habit No sweets').count === 'day 0: 0, day 2: 2'],
      ],
    },
  ),
  // #10215: time that is tracked after it was rounded elsewhere
  scene(
    'v7a',
    'The phone rounds 20 minutes up to 30 without a network, the computer works 5 more minutes later',
    'Thirty-five minutes.',
    [
      ['09:00', 'A', 'work', 'Report', 20],
      ['09:30', 'B', 'offline'],
      ['10:00', 'B', 'roundUp', 'Report'],
      ['10:05', 'A', 'work', 'Report', 5],
      ['11:00', 'B', 'online'],
    ],
  ),
  scene(
    'v7b',
    'The phone rounds up two tasks without a network, the computer runs a timer on one of them',
    'Fifty minutes on the report, 15 on the budget table.',
    [
      ['09:00', 'A', 'work', 'Report', 20],
      ['09:10', 'A', 'work', 'Make table', 10],
      ['09:30', 'B', 'offline'],
      ['10:00', 'B', 'roundUp', 'Report'],
      ['10:01', 'B', 'roundUp', 'Make table'],
      ['10:05', 'A', 'start', 'Report'],
      ['10:25', 'A', 'stop'],
      ['11:00', 'B', 'online'],
    ],
  ),
  // b05: a change on a task that was archived elsewhere
  scene(
    'v8a',
    'The computer puts a finished task away. The phone corrects its time and attaches a link later, without having seen that',
    'It is in the archive, with 20 minutes and the link.',
    [
      ['09:00', 'A', 'work', 'Report', 30],
      ['09:05', 'A', 'done', 'Report'],
      ['10:00', 'B', 'offline'],
      ['11:00', 'A', 'putAway', 'Report'],
      ['12:00', 'B', 'setTime', 'Report', 0, 20],
      ['12:10', 'B', 'link', 'Report', 'draft'],
      ['13:00', 'B', 'online'],
    ],
    {
      // On one device nobody can change it like this any more.
      checks: (see) => [
        ['archived', see('task Report').place === 'archive'],
        ['20 minutes', see('task Report').time === 'day 0: 20'],
        ['the link', see('task Report').links === 'draft'],
      ],
      fine: [['task Report', 'time,links']],
    },
  ),
  scene(
    'v8b',
    'The phone corrects the time of a subtask without a network, the computer archives the whole task later',
    'All of it is in the archive, with 20 minutes on the subtask.',
    [
      ['09:00', 'A', 'work', 'Boxes', 30],
      ['10:00', 'B', 'offline'],
      ['10:10', 'B', 'setTime', 'Boxes', 0, 20],
      ['17:00', 'A', 'done', 'Boxes', 'Van', 'Move house'],
      ['17:05', 'A', 'archive', 'Move house'],
      ['18:00', 'B', 'online'],
    ],
  ),
  // p04, played beside today's sync
  scene(
    'v9a',
    'The computer deletes a project while the phone adds a task with a subtask to it',
    'All gone, or all there, and the same on both. Nothing that nobody can find.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'add', 'Water plants', 'Garden'],
      ['09:11', 'B', 'sub', 'Fill can', 'Water plants'],
      ['09:20', 'A', 'removeProject', 'Garden'],
      ['10:00', 'B', 'online'],
    ],
    {
      checks: (see) => [
        [
          'both or none',
          see.has('task Water plants') === see.has('task Fill can') &&
            see('task Water plants').place !== 'NOWHERE' &&
            see('task Fill can').place !== 'NOWHERE',
        ],
      ],
      fine: [
        [/^task (Water plants|Fill can|Seeds)$/, '*'],
        ['project Garden', '*'],
      ],
    },
  ),
  scene(
    'v9b',
    'The computer deletes a project while the phone moves a task into it, and later works on it',
    'The moved task can be found, or it is gone, and the same on both.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'A', 'removeProject', 'Garden'],
      ['09:20', 'B', 'move', 'Fix bike', 'Garden'],
      ['10:00', 'B', 'online'],
      ['11:00', 'B', 'add', 'Oil chain', 'Home'],
    ],
    {
      checks: (see) => [['can be found', see('task Fix bike').place !== 'NOWHERE']],
      fine: [
        [/^task (Fix bike|Seeds)$/, '*'],
        ['project Garden', '*'],
      ],
    },
  ),
];
