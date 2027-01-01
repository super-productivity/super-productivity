import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGantt,
  dateFromDayIndex,
  dayIndexFromStr,
  dayIndexFromTs,
  GanttTask,
} from './gantt-layout';

const H = 60 * 60 * 1000;
const base = (id: string, extra: Partial<GanttTask> = {}): GanttTask => ({
  id,
  title: id,
  isDone: false,
  timeEstimate: 0,
  ...extra,
});
/** Day offset relative to 2026-12-01, the reference day of these tests. */
const D0 = dayIndexFromStr('2026-12-01');
const rel = (day: number | null): number | null => (day === null ? null : day - D0);

test('day index helpers use calendar days', () => {
  assert.equal(dayIndexFromStr('1970-01-02'), 1);
  assert.equal(dayIndexFromStr('2000-01-01'), 10957);
  // local 23:30 still belongs to that local day
  assert.equal(dayIndexFromTs(new Date(2000, 0, 1, 23, 30).getTime()), 10957);
  assert.equal(dateFromDayIndex(10957).toISOString().slice(0, 10), '2000-01-01');
});

test('bar placement: planned day, estimate length, done day, unscheduled', () => {
  const tasks = [
    base('dueDay', { dueDay: '2026-12-03' }),
    base('withTime', { dueWithTime: new Date(2026, 11, 2, 15).getTime() }),
    base('long', { dueDay: '2026-12-01', timeEstimate: 20 * H }), // 2.5 days → 3
    base('doneLate', {
      isDone: true,
      dueDay: '2026-12-01',
      doneOn: new Date(2026, 11, 4, 10).getTime(),
    }),
    base('doneNoDue', { isDone: true, doneOn: new Date(2026, 11, 5, 9).getTime() }),
    base('undated', { timeEstimate: 2 * H }),
  ];
  const m = buildGantt({ tasks, allTasks: tasks, deps: {}, todayStr: '2026-12-02' });
  assert.deepEqual(
    m.rows.map((r) => [r.id, rel(r.startDay), rel(r.endDay)]),
    [
      ['long', 0, 2],
      ['doneLate', 0, 3],
      ['withTime', 1, 1],
      ['dueDay', 2, 2],
      ['doneNoDue', 4, 4],
    ],
  );
  assert.deepEqual(
    m.unscheduled.map((r) => r.id),
    ['undated'],
  );
  // padded one day before the earliest start; at least 14 days visible
  assert.equal(rel(m.startDay), -1);
  assert.equal(rel(m.endDay), 13);
  assert.equal(rel(m.todayDay), 1);
});

test('edges: conflict when blocked starts on or before its open blocker ends', () => {
  const tasks = [
    base('a', { dueDay: '2026-12-01', timeEstimate: 24 * H }), // days 0..2
    base('b', { dueDay: '2026-12-03' }), // starts on a's last day → bars overlap → conflict
    base('c', { dueDay: '2026-12-04' }), // starts the day after a ends → fine
    base('e', { dueDay: '2026-11-30', isDone: true }), // done blocker never conflicts
    base('loose'), // undated, no links → unscheduled
  ];
  const deps = { b: ['a'], c: ['a'], a: ['e'] };
  const m = buildGantt({ tasks, allTasks: tasks, deps, todayStr: '2026-12-01' });
  assert.deepEqual(m.edges, [
    { fromId: 'e', toId: 'a', isConflict: false },
    { fromId: 'a', toId: 'b', isConflict: true },
    { fromId: 'a', toId: 'c', isConflict: false },
  ]);
  assert.deepEqual(
    m.unscheduled.map((r) => r.id),
    ['loose'],
  );
});

test('projected: undated chain tasks start today or after their latest open blocker', () => {
  const tasks = [
    base('order', { timeEstimate: 1 * H }), // undated root → today (day 1)
    base('receive', { timeEstimate: 40 * H }), // 5 days after order → days 2..6
    base('solder', { dueDay: '2026-12-03', timeEstimate: 2 * H }), // planned, stays
    base('test'), // after receive (day 6) and solder (day 2) → day 7
    base('doneDep', { isDone: true }), // done blockers don't push
  ];
  const deps = { receive: ['order'], test: ['receive', 'solder', 'doneDep'] };
  const m = buildGantt({ tasks, allTasks: tasks, deps, todayStr: '2026-12-02' });
  assert.deepEqual(
    m.rows.map((r) => [r.id, rel(r.startDay), rel(r.endDay), r.isProjected]),
    [
      ['order', 1, 1, true],
      ['solder', 2, 2, false], // same start: shorter bar first
      ['receive', 2, 6, true],
      ['test', 7, 7, true],
    ],
  );
  assert.deepEqual(
    m.unscheduled.map((r) => r.id),
    ['doneDep'],
  );
});

test('projected: a cycle in synced data still terminates', () => {
  const tasks = [base('p'), base('q')];
  const m = buildGantt({
    tasks,
    allTasks: tasks,
    deps: { p: ['q'], q: ['p'] },
    todayStr: '2026-12-01',
  });
  assert.equal(m.rows.length, 2);
});

test('deadline: marked on the row; late when an open task ends after it', () => {
  const tasks = [
    base('late', {
      dueDay: '2026-12-01',
      timeEstimate: 24 * H,
      deadlineDay: '2026-12-02',
    }),
    base('ok', {
      dueDay: '2026-12-01',
      deadlineWithTime: new Date(2026, 11, 1, 18).getTime(),
    }),
    base('doneLate', { dueDay: '2026-12-01', isDone: true, deadlineDay: '2026-11-20' }),
  ];
  const m = buildGantt({ tasks, allTasks: tasks, deps: {}, todayStr: '2026-12-01' });
  assert.deepEqual(
    m.rows.map((r) => [r.id, rel(r.deadlineDay), r.isLate]),
    [
      ['ok', 0, false],
      ['doneLate', -11, false],
      ['late', 1, true],
    ],
  );
  assert.equal(rel(m.startDay), -12); // axis includes the earliest deadline
});

test('deadline: an open task past its deadline is late even if planned earlier', () => {
  const tasks = [base('overdue', { dueDay: '2026-11-20', deadlineDay: '2026-11-25' })];
  const m = buildGantt({ tasks, allTasks: tasks, deps: {}, todayStr: '2026-12-01' });
  assert.equal(m.rows[0].isLate, true);
});

test('blockers outside the visible set still count as open', () => {
  const visible = [base('x', { dueDay: '2026-12-01' })];
  const all = [...visible, base('otherProject')];
  const m = buildGantt({
    tasks: visible,
    allTasks: all,
    deps: { x: ['otherProject'] },
    todayStr: '2026-12-01',
  });
  assert.equal(m.rows[0].openBlockerCount, 1);
  assert.deepEqual(m.edges, []);
});

test('empty input still yields a two-week axis around today', () => {
  const m = buildGantt({ tasks: [], allTasks: [], deps: {}, todayStr: '2026-12-01' });
  assert.equal(rel(m.startDay), -1);
  assert.equal(rel(m.endDay), 13);
});
