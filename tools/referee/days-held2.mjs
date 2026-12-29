// Four days written on 2026-12-27, before anything about way B was read. Kept back like the first ten.
const person = (id, line, right, steps, more = {}) => ({ id, kind: 'person', line, right, steps, isHeld: true, ...more });
export const DAYS = [
  person('n1', 'The computer moves a task to another project while the phone plans it for tomorrow morning with a bell',
    'It is in the other project, planned for tomorrow at eight, and it rings then.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'B', 'schedule', 'Call Anna', 1, '08:00'],
      ['09:20', 'A', 'move', 'Call Anna', 'Home'],
      ['10:00', 'B', 'online'],
      ['11:00', 'B', 'add', 'Stamps', 'Home'],
    ]),
  person('n2', 'Somebody works on the same task before midnight on the phone without a network, and after midnight on the computer',
    '25 minutes on the first day, 10 on the second.',
    [
      ['22:00', 'B', 'offline'],
      ['23:40', 'B', 'work', 'Report', 25],
      ['+1 00:20', 'A', 'work', 'Report', 10],
      ['+1 08:00', 'B', 'online'],
      ['+1 08:30', 'A', 'rename', 'Report', 'Report 2'],
    ]),
  person('n3', 'The computer deletes one subtask while the phone finishes the task with its other subtask',
    'The task is done, with one subtask that is done. The other one is gone.',
    [
      ['09:00', 'B', 'offline'],
      ['09:10', 'A', 'remove', 'Make table'],
      ['09:20', 'B', 'done', 'Collect numbers', 'Budget'],
      ['09:25', 'B', 'work', 'Collect numbers', 15],
      ['10:00', 'B', 'online'],
    ]),
  person('n4', 'The phone finishes the day without a network and puts two tasks away, while the computer adds a tag and notes to them',
    'Both are in the archive, one with the tag, the other with the notes.',
    [
      ['16:00', 'B', 'offline'],
      ['16:30', 'B', 'done', 'Slides', 'Fix bike'],
      ['17:00', 'A', 'tag', 'Slides', 'urgent'],
      ['17:10', 'A', 'notes', 'Fix bike', 'new chain'],
      ['18:00', 'B', 'finishDay'],
      ['+1 08:00', 'B', 'online'],
      ['+1 09:00', 'A', 'add', 'Bell', 'Home'],
    ]),
];
