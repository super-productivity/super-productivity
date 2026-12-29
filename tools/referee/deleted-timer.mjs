// From reading C's code: a task is deleted while its timer runs on the other device, both
// online. The timer runs in real time, for 10 to 13 seconds. Play it with --file=.
const one = (nr) => ({
  id: `g${nr}`,
  kind: 'attack',
  line: 'The computer deletes a task whose timer really runs on the phone, both online',
  right: 'It is gone.',
  steps: [
    ['09:00', 'B', 'start', 'Report'],
    ['09:00', 'A', 'pauseFor', 9000 + nr * 700],
    ['09:00', 'A', 'remove', 'Report'],
    ['09:01', 'A', 'rename', 'Seeds', 'x'],
    ['09:02', 'B', 'rename', 'Fix bike', 'y'],
  ],
});
export const DAYS = [1, 2, 3, 4, 5, 6].map(one);
