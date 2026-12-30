import { DEFAULT_PROJECT } from '../../../../features/project/project.const';
import {
  addProject,
  archiveProject,
  completeProject,
} from '../../../../features/project/store/project.actions';
import { EMPTY_SIMPLE_COUNTER } from '../../../../features/simple-counter/simple-counter.const';
import { SimpleCounterType } from '../../../../features/simple-counter/simple-counter.model';
import { addSimpleCounter } from '../../../../features/simple-counter/store/simple-counter.actions';
import { addTaskRepeatCfgToTask } from '../../../../features/task-repeat-cfg/store/task-repeat-cfg.actions';
import { DEFAULT_TASK_REPEAT_CFG } from '../../../../features/task-repeat-cfg/task-repeat-cfg.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { add, archive, MIN, newTask, PairCtx, sub } from './pairs-acts';

/**
 * What the changes of `pairs-acts-more.ts` need in the account that the pairs are played in.
 * Apart from them, because `pairs-acts.ts` uses it and they use `pairs-acts.ts`.
 */
/** What the first world lacks. Made before the archive is filled. */
export const makeMoreWorld = async (c: PairCtx): Promise<void> => {
  const run = c.dispatch;
  for (const id of ['pD', 'pE'])
    await run(addProject({ project: { ...DEFAULT_PROJECT, id, title: id } }));
  await run(
    add(newTask(c, 'd1', { projectId: 'pD' })),
    add(newTask(c, 'e1', { projectId: 'pE' })),
    archiveProject({ id: 'pD' }),
    completeProject({ id: 'pE', doneOn: c.at(8, -1) }),
    // An appointment that rings now.
    add(newTask(c, 'a')),
    TaskSharedActions.scheduleTaskWithTime({
      task: newTask(c, 'a'),
      dueWithTime: c.at(12),
      remindAt: c.at(11),
      isMoveToBacklog: false,
    }),
    // Its deadline is today and its reminder rings. It was set days ago.
    add(newTask(c, 'd')),
    TaskSharedActions.setDeadline({
      taskId: 'd',
      deadlineWithTime: c.at(18),
      deadlineRemindAt: c.at(11),
    }),
    // One subtask only.
    add(newTask(c, 'w')),
    sub(newTask(c, 'w1', { timeEstimate: 20 * MIN }), 'w'),
    // Planned for the day after tomorrow.
    add(newTask(c, 'q1', { dueDay: c.day(2) })),
    add(newTask(c, 'q2', { dueDay: c.day(2) })),
    add(newTask(c, 'q3', { dueDay: c.day(2) })),
    // For the flush of the archive.
    add(newTask(c, 'j_a')),
    add(newTask(c, 'j_b')),
    // An archived copy of the repeating task, and an open one from yesterday.
    add(newTask(c, 'rA', { repeatCfgId: 'r1' })),
    add(newTask(c, 'rO', { repeatCfgId: 'r1', dueDay: c.day(-1) })),
    // Archived long ago.
    add(newTask(c, 'o', { notes: 'old note', issueId: 'i', issueType: 'ICAL' })),
    sub(newTask(c, 'o1'), 'o'),
    sub(newTask(c, 'o2'), 'o'),
    add(newTask(c, 'l', { notes: 'a month old' })),
  );
  await run(
    // A second series whose task for today is not there yet.
    add(newTask(c, 'r2a')),
    addTaskRepeatCfgToTask({
      taskId: 'r2a',
      taskRepeatCfg: {
        ...DEFAULT_TASK_REPEAT_CFG,
        id: 'r2',
        title: 'r2',
        projectId: 'pA',
        repeatCycle: 'DAILY',
        quickSetting: 'DAILY',
        startDate: c.day(-1),
        lastTaskCreationDay: c.day(-1),
      },
    }),
    TaskSharedActions.updateTask({ task: { id: 'r2a', changes: { isDone: true } } }),
    addSimpleCounter({
      simpleCounter: {
        ...EMPTY_SIMPLE_COUNTER,
        id: 'h4',
        title: 'h4',
        isEnabled: true,
        type: SimpleCounterType.StopWatch,
        countOnDay: { [c.day(0)]: 60 * MIN },
      },
    }),
  );
  for (const id of ['w1', 'y1', 'z', 'o1', 'o2', 'rA', 'l']) await c.track(id, 5 * MIN);
};

/** After the first tasks went to the archive: old ones, in both of its parts. */
export const fillArchive = async (c: PairCtx): Promise<void> => {
  const past = (id: string, days: number): Promise<void> =>
    archive(c, [id], { doneOn: c.at(8, -days) });
  // The first time, everything that is old moves on to the old part.
  await past('o', 400);
  await archive(c, ['z', 'y']);
  await past('l', 30);
  await archive(c, ['rA']);
};
