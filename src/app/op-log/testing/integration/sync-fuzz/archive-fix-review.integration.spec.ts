import { TestBed } from '@angular/core/testing';
import { ArchiveDbAdapter } from '../../../../core/persistence/archive-db-adapter.service';
import { ArchiveService } from '../../../../features/archive/archive.service';
import { TaskArchiveService } from '../../../../features/archive/task-archive.service';
import { DEFAULT_TASK, Task, TaskState } from '../../../../features/tasks/task.model';
import { DEFAULT_PROJECT } from '../../../../features/project/project.const';
import { addProject } from '../../../../features/project/store/project.actions';
import {
  addSubTask,
  setCurrentTask,
} from '../../../../features/tasks/store/task.actions';
import { TaskTimeSyncService } from '../../../../features/tasks/task-time-sync.service';
import {
  syncTimeSpent,
  TimeTrackingActions,
} from '../../../../features/time-tracking/store/time-tracking.actions';
import {
  WorkContext,
  WorkContextType,
} from '../../../../features/work-context/work-context.model';
import { getCompleteStateForWorkContext } from '../../../../features/worklog/util/get-complete-state-for-work-context.util';
import { mapArchiveToWorklog } from '../../../../features/worklog/util/map-archive-to-worklog';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { ConflictLocalWinOpsService } from '../../../sync/conflict-local-win-ops.service';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/**
 * Scenes from the third review of the archive fix, #12944 (2026-12-28). Device A
 * archives a task that device B edits. Each test expects what `master` does, or
 * something better: all 66 pass on `master` at a91caa6, and 40 fail with the fix at
 * 6330e5d. Whoever takes the fix up again (#12930) can start here.
 */
const INBOX = 'INBOX_PROJECT';
const DAY = '2026-07-13';
const MINUTE = 60_000;
const daysAgo = (days: number): number => {
  const ms = days * 86_400_000;
  return Date.now() - ms;
};
type Own = Pick<Task, 'title' | 'notes' | 'timeEstimate' | 'timeSpent'>;

for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
  const transport = providerId ?? 'SuperSync';
  describe(`archive fix review / ${transport}`, () => {
    let harness: SyncFuzzHarness;
    let a: FuzzDevice;
    let b: FuzzDevice;
    let c: FuzzDevice;

    const tasks = async (): Promise<Record<string, Task>> =>
      (
        (await harness.state()) as unknown as {
          tasks: { entities: Record<string, Task> };
        }
      ).tasks.entities;

    const seen = (device: FuzzDevice, id: string): Promise<Own | string> =>
      harness.as(device, async () => {
        const live = (await tasks())[id];
        const db = TestBed.inject(ArchiveDbAdapter);
        const young = await db.loadArchiveYoung();
        const old = await db.loadArchiveOld();
        const archived = young?.task.entities[id] ?? old?.task.entities[id];
        const task = live ?? archived;
        if (!task) return 'gone';
        const { title, notes, timeEstimate, timeSpent } = task;
        const own = { title, notes, timeEstimate, timeSpent: timeSpent / MINUTE };
        return live
          ? `active${archived ? '+archived' : ''} ${JSON.stringify(own)}`
          : (own as Own);
      });

    const newTask = (id: string, projectId = INBOX): Task => ({
      ...DEFAULT_TASK,
      id,
      title: id,
      projectId,
      created: Date.now(),
    });
    const update = (id: string, changes: Partial<Task>): Promise<void> =>
      harness.dispatch(TaskSharedActions.updateTask({ task: { id, changes } }));
    const track = async (id: string, minutes: number): Promise<void> => {
      const duration = minutes * MINUTE;
      const task = (await tasks())[id];
      await harness.dispatch(
        TimeTrackingActions.addTimeSpent({
          task,
          date: DAY,
          duration,
          isFromTrackingReminder: false,
        }),
      );
      await harness.dispatch(syncTimeSpent({ taskId: id, date: DAY, duration }));
    };
    /** DialogTimeEstimateComponent.submit(): the edited day over the current map. */
    const editTime = async (id: string, minutes: number): Promise<void> => {
      const task = (await tasks())[id];
      await update(id, {
        timeEstimate: task.timeEstimate,
        timeSpentOnDay: { ...task.timeSpentOnDay, [DAY]: minutes * MINUTE },
      });
    };
    const archive = async (...ids: string[]): Promise<void> => {
      for (const id of ids) await update(id, { isDone: true, doneOn: Date.now() });
      await archiveDone(...ids);
    };
    const archiveDone = async (...ids: string[]): Promise<void> => {
      const all = await tasks();
      const parents = ids.map((id) => ({
        ...all[id],
        subTasks: all[id].subTaskIds.map((sub) => all[sub]),
      }));
      await TestBed.inject(ArchiveService).moveTasksToArchiveAndFlushArchiveIfDue(
        parents,
      );
      await harness.dispatch(TaskSharedActions.moveToArchive({ tasks: parents }));
    };
    const editArchived = (id: string, changes: Partial<Task>): Promise<void> =>
      TestBed.inject(TaskArchiveService).updateTask(id, changes);
    const restore = async (id: string): Promise<void> => {
      const db = TestBed.inject(ArchiveDbAdapter);
      const task = ((await db.loadArchiveYoung())?.task.entities[id] ??
        (await db.loadArchiveOld())?.task.entities[id])!;
      await harness.dispatch(TaskSharedActions.restoreTask({ task, subTasks: [] }));
    };
    const on = async (device: FuzzDevice, run: () => Promise<void>): Promise<void> => {
      harness.tick();
      await harness.as(device, run);
    };
    /** Syncs until nothing moves, restarts everyone, and says what each device shows. */
    const settle = async (
      order: FuzzDevice[],
      ids: string[],
    ): Promise<Record<string, unknown>[]> => {
      for (let round = 0; round < 6; round++) {
        for (const device of order) await harness.sync(device);
      }
      for (const device of order) await harness.restart(device);
      const late = await harness.addDevice('late');
      await harness.sync(late);
      await harness.sync(late);
      const after: Record<string, unknown>[] = [];
      for (const device of [...order, late]) {
        const entry: Record<string, unknown> = { device: device.name };
        for (const id of ids) entry[id] = await seen(device, id);
        after.push(entry);
      }
      return after;
    };
    const expectAll = (
      after: Record<string, unknown>[],
      id: string,
      expected: Partial<Own>,
    ): void => {
      for (const entry of after) {
        expect(entry[id])
          .withContext(`${id} on ${entry['device']}`)
          .toEqual(jasmine.objectContaining(expected));
      }
    };

    beforeEach(async () => {
      harness = await SyncFuzzHarness.create(providerId && { providerId });
      a = await harness.addDevice('A');
      b = await harness.addDevice('B');
      c = await harness.addDevice('C');
      await harness.as(a, async () => {
        await harness.dispatch(
          addProject({ project: { ...DEFAULT_PROJECT, id: 'P1', title: 'P1' } }),
        );
        for (const [id, projectId] of [
          ['t1', INBOX],
          ['t2', INBOX],
          ['p1', 'P1'],
        ]) {
          await harness.dispatch(
            TaskSharedActions.addTask({
              task: newTask(id, projectId),
              workContextId: projectId,
              workContextType: WorkContextType.PROJECT,
              isAddToBacklog: false,
              isAddToBottom: true,
            }),
          );
        }
        await harness.dispatch(addSubTask({ task: newTask('s1'), parentId: 't2' }));
        await harness.dispatch(addSubTask({ task: newTask('s2'), parentId: 't2' }));
      });
      for (const device of [a, b, c]) expect(await harness.sync(device)).toBe(true);
    }, 60_000);

    afterEach(() => SyncFuzzHarness.dispose());

    // --- older text beats newer text -------------------------------------------------
    for (const field of ['notes', 'title'] as const) {
      it(`T50 keeps the archiving device's newer ${field}, two devices`, async () => {
        await on(b, () => track('t1', 5));
        await harness.sync(b);
        await on(b, () => update('t1', { [field]: 'older' }));
        await on(a, async () => {
          await update('t1', { [field]: 'newer' });
          await archive('t1');
        });
        expectAll(await settle([a, b, c], ['t1']), 't1', {
          [field]: 'newer',
        });
      }, 90_000);
    }

    it("T51 keeps the archiving device's newer notes, C's rename causes the conflict", async () => {
      await on(c, () => update('t1', { title: 'from C' }));
      await harness.sync(c);
      await on(b, () => update('t1', { notes: 'older' }));
      await on(a, async () => {
        await update('t1', { notes: 'newer' });
        await archive('t1');
      });
      expectAll(await settle([a, b, c], ['t1']), 't1', { notes: 'newer' });
    }, 90_000);

    it("T52 keeps the archiving device's newer notes, only notes and two devices", async () => {
      await on(b, () => update('t1', { notes: 'first' }));
      await harness.sync(b);
      await on(b, () => update('t1', { notes: 'older' }));
      await on(a, async () => {
        await update('t1', { notes: 'newer' });
        await archive('t1');
      });
      expectAll(await settle([a, b, c], ['t1']), 't1', { notes: 'newer' });
    }, 90_000);

    // --- a restore beside edits of the archived copy ----------------------------------
    /** t1 with 20 minutes, archived on all devices. */
    const archivedEverywhere = async (): Promise<void> => {
      await on(a, () => track('t1', 20));
      await on(a, () => archive('t1'));
      for (const device of [a, b, c]) await harness.sync(device);
    };

    it('T60 keeps the hour tracked on a restored task when another device corrects an earlier day', async () => {
      await archivedEverywhere();
      // The history: one day of an archived task corrected.
      await on(a, async () => {
        const db = TestBed.inject(ArchiveDbAdapter);
        const task = (await db.loadArchiveYoung())!.task.entities['t1']!;
        await editArchived('t1', {
          timeSpentOnDay: { ...task.timeSpentOnDay, ['2026-07-12']: 25 * MINUTE },
        });
      });
      await on(b, async () => {
        await restore('t1');
        await track('t1', 60);
      });
      const after = await settle([a, b, c], ['t1']);
      const own = after.find(({ device }) => device === 'B')!['t1'] as string;
      expect(JSON.parse(own.slice(own.indexOf('{'))).timeSpent).toBeGreaterThanOrEqual(
        80,
      );
    }, 90_000);

    it("T61 keeps the restoring device's newer title there after the app restarts", async () => {
      await archivedEverywhere();
      await on(a, () => editArchived('t1', { title: 'older' }));
      await on(b, async () => {
        await restore('t1');
        await update('t1', { title: 'newer' });
      });
      const after = await settle([a, b, c], ['t1']);
      expect(after.find(({ device }) => device === 'B')!['t1']).toMatch(/"newer"/);
    }, 90_000);

    it('T62 keeps that newer title when the task is archived again after the restart', async () => {
      await archivedEverywhere();
      await on(a, () => editArchived('t1', { title: 'older' }));
      await on(b, async () => {
        await restore('t1');
        await update('t1', { title: 'newer' });
      });
      for (const device of [a, b, c]) await harness.sync(device);
      await harness.restart(b);
      await on(b, () => archive('t1'));
      expectAll(await settle([b, a, c], ['t1']), 't1', { title: 'newer' });
    }, 90_000);

    // --- a restored family beside edits of its archived subtask -------------------------
    const restoreFamily = async (): Promise<void> => {
      const db = TestBed.inject(ArchiveDbAdapter);
      const { entities } = (await db.loadArchiveYoung())!.task;
      const task = entities['t2']!;
      await harness.dispatch(
        TaskSharedActions.restoreTask({
          task,
          subTasks: task.subTaskIds.map((id) => entities[id]!),
        }),
      );
    };
    const timeOf = (value: unknown): unknown =>
      typeof value !== 'string'
        ? (value as Own).timeSpent
        : value.includes('{')
          ? JSON.parse(value.slice(value.indexOf('{'))).timeSpent
          : value;
    const familyArchivedEverywhere = async (): Promise<void> => {
      await on(a, () => track('s1', 20));
      await on(a, () => archive('t2'));
      for (const device of [a, b, c]) await harness.sync(device);
    };
    for (const isArchivedAgain of [false, true]) {
      const then = isArchivedAgain ? ', then A archives it again' : '';
      it(`T64 keeps a restored subtask and its time, two devices${then}`, async () => {
        await familyArchivedEverywhere();
        await on(a, () => editArchived('s1', { notes: 'first' }));
        await harness.sync(a);
        await on(c, async () => {
          await editArchived('s1', { title: 'from C' });
          await restoreFamily();
        });
        await on(a, () => editArchived('s1', { title: 'from A' }));
        await harness.sync(c);
        await harness.sync(a);
        if (isArchivedAgain) {
          for (const device of [b, c, a]) await harness.sync(device);
          await on(a, () => archive('t2'));
        }
        const after = await settle([a, c, b], ['s1', 't2']);
        for (const entry of after) {
          expect(timeOf(entry['s1'])).withContext(`${entry['device']}`).toBe(20);
        }
      }, 90_000);

      it(`T65 keeps a restored subtask and its time, three devices${then}`, async () => {
        await familyArchivedEverywhere();
        await on(c, () => editArchived('s1', { title: 'from C' }));
        await on(b, () => editArchived('s1', { notes: 'from B' }));
        await on(a, () => editArchived('s1', { title: 'from A' }));
        await on(c, restoreFamily);
        for (const device of [c, b, a]) await harness.sync(device);
        if (isArchivedAgain) {
          for (const device of [b, c, a]) await harness.sync(device);
          await on(a, () => archive('t2'));
        }
        const after = await settle([a, b, c], ['s1', 't2']);
        for (const entry of after) {
          expect(timeOf(entry['s1'])).withContext(`${entry['device']}`).toBe(20);
        }
      }, 90_000);
    }

    // The cause of T65: the older step that re-sends surviving fields as a row
    // doubles the branch's own re-send. Without that step the time stays.
    it('T66 cause of T65: right without the second re-send', async () => {
      spyOn(
        ConflictLocalWinOpsService.prototype,
        '_reemitSurvivingLocalFields',
      ).and.resolveTo([]);
      await familyArchivedEverywhere();
      await on(c, () => editArchived('s1', { title: 'from C' }));
      await on(b, () => editArchived('s1', { notes: 'from B' }));
      await on(a, () => editArchived('s1', { title: 'from A' }));
      await on(c, restoreFamily);
      for (const device of [c, b, a]) await harness.sync(device);
      const after = await settle([a, b, c], ['s1', 't2']);
      for (const entry of after) {
        expect(timeOf(entry['s1'])).withContext(`${entry['device']}`).toBe(20);
      }
    }, 90_000);

    // --- a task done weeks ago goes straight into the old archive ----------------------
    for (const days of [20, 22]) {
      it(`T63 a task done ${days} days ago is not active and archived at once after a restore`, async () => {
        await on(b, () => update('t1', { notes: 'from B' }));
        await on(a, async () => {
          await update('t1', { isDone: true, doneOn: daysAgo(days) });
          await archiveDone('t1');
        });
        for (const device of [b, a, b]) await harness.sync(device);
        await on(a, () => restore('t1'));
        const after = await settle([a, b, c], ['t1']);
        for (const entry of after) {
          expect(entry['t1'])
            .withContext(`${entry['device']}`)
            .toMatch(/^active \{/);
        }
      }, 90_000);
    }

    // As WorklogService._loadWorklogForWorkContext() for the history of a project.
    it('T67 the history of the project has the time tracked after that restore', async () => {
      await on(b, () => update('t1', { notes: 'from B' }));
      await on(a, async () => {
        await update('t1', { isDone: true, doneOn: daysAgo(22) });
        await archiveDone('t1');
      });
      for (const device of [b, a, b]) await harness.sync(device);
      await on(a, async () => {
        await restore('t1');
        await track('t1', 30);
      });
      for (const device of [a, b, a]) await harness.sync(device);
      const minutes = await harness.as(a, async () => {
        const state = (await harness.state()) as unknown as { tasks: TaskState };
        const archived = await TestBed.inject(TaskArchiveService).load();
        const { completeStateForWorkContext, nonArchiveTaskIds } =
          getCompleteStateForWorkContext(
            { id: INBOX, type: WorkContextType.PROJECT } as WorkContext,
            state.tasks,
            archived,
          );
        const { totalTimeSpent } = mapArchiveToWorklog(
          completeStateForWorkContext,
          nonArchiveTaskIds,
          { workStart: {}, workEnd: {} },
          1,
          'en-GB',
          DAY,
        );
        return Math.round(totalTimeSpent / MINUTE);
      });
      expect(minutes).toBe(30);
    }, 90_000);

    // --- a corrected total against tracked time --------------------------------------
    for (const [name, order] of Object.entries({
      ['A first']: () => [a, b, c],
      ['B first']: () => [b, a, c],
    })) {
      for (const isArchived of [true, false]) {
        it(`T2 keeps an hour tracked beside a corrected total, ${isArchived ? 'archived' : 'active'} / ${name}`, async () => {
          await on(a, () => track('t1', 20));
          for (const device of [a, b, c]) await harness.sync(device);
          await on(b, () => editTime('t1', 25));
          await on(a, async () => {
            await track('t1', 60);
            if (isArchived) await archive('t1');
          });
          const after = await settle(order(), ['t1']);
          if (isArchived) {
            for (const entry of after) {
              expect((entry['t1'] as Own).timeSpent)
                .withContext(`${entry['device']}`)
                .toBeGreaterThanOrEqual(80);
            }
          }
        }, 90_000);
      }

      // --- the last tick batch is flushed after the archive op ------------------------
      for (const withNote of [true, false]) {
        it(`T3 counts the running subtask's last batch once, B ${withNote ? 'wrote a note' : 'tracked'} / ${name}`, async () => {
          await on(b, () =>
            withNote ? update('s1', { notes: 'from B' }) : track('s1', 3),
          );
          await on(a, async () => {
            // As TaskService: ticks change the state and accumulate, a change of
            // the current task flushes the batch.
            const timeSync = TestBed.inject(TaskTimeSyncService);
            const sub = timeSync.taskChange$.subscribe(() => timeSync.flush());
            await harness.dispatch(setCurrentTask({ id: 's1' }));
            const duration = 4 * MINUTE;
            await harness.dispatch(
              TimeTrackingActions.addTimeSpent({
                task: (await tasks())['s1'],
                date: DAY,
                duration,
                isFromTrackingReminder: false,
              }),
            );
            timeSync.accumulate('s1', duration, DAY);
            await archive('t2');
            sub.unsubscribe();
          });
          const after = await settle(order(), ['s1', 't2']);
          for (const entry of after) {
            for (const id of ['s1', 't2']) {
              expect((entry[id] as Own).timeSpent)
                .withContext(`${id} on ${entry['device']}`)
                .toBeLessThanOrEqual(withNote ? 4 : 7);
            }
          }
        }, 90_000);
      }

      // --- a later edit of the archived family ----------------------------------------
      it(`T11 keeps the archiving device's later edit of another subtask / ${name}`, async () => {
        await on(b, () => track('s1', 3));
        await on(a, () => archive('t2'));
        await on(a, () => editArchived('s2', { title: 'worklog' }));
        const after = await settle(order(), ['s1', 's2']);
        expect(after.find(({ device }) => device === 'A')!['s2'])
          .withContext('A')
          .toEqual(jasmine.objectContaining({ title: 'worklog' }));
      }, 90_000);

      it(`T11b keeps the archiving device's later edit of the parent / ${name}`, async () => {
        await on(b, () => track('s1', 3));
        await on(a, () => archive('t2'));
        await on(a, () => editArchived('t2', { notes: 'worklog' }));
        const after = await settle(order(), ['s1', 't2']);
        expect(after.find(({ device }) => device === 'A')!['t2'])
          .withContext('A')
          .toEqual(jasmine.objectContaining({ notes: 'worklog' }));
      }, 90_000);

      it(`T11c keeps the archiving device's later time on another subtask / ${name}`, async () => {
        await on(b, () => track('s1', 3));
        await on(a, () => archive('t2'));
        await on(a, () => editArchived('s2', { timeSpentOnDay: { [DAY]: 30 * MINUTE } }));
        const after = await settle(order(), ['s1', 's2', 't2']);
        expect((after.find(({ device }) => device === 'A')!['s2'] as Own).timeSpent)
          .withContext('A')
          .toBe(30);
      }, 90_000);

      // --- restored before the first sync ----------------------------------------------
      it(`T1 keeps a task that was restored before the first sync / ${name}`, async () => {
        await on(b, () => update('t1', { notes: 'from B' }));
        await on(a, async () => {
          await archive('t1');
          await restore('t1');
        });
        const after = await settle(order(), ['t1']);
        for (const entry of after) {
          expect(entry['t1'])
            .withContext(`${entry['device']}`)
            .toMatch(/^active/);
        }
      }, 90_000);

      // --- project deleted after archiving ---------------------------------------------
      it(`T4 project deleted after the archiving / ${name}`, async () => {
        await on(b, () => update('p1', { notes: 'from B' }));
        await on(a, () => archive('p1'));
        await on(a, async () => {
          await harness.dispatch(
            TaskSharedActions.deleteProject({
              projectId: 'P1',
              noteIds: [],
              allTaskIds: [],
            }),
          );
        });
        await settle(order(), ['p1']);
        expect(harness.events.filter(({ kind }) => kind !== 'dev-error')).toEqual([]);
      }, 90_000);
    }
  });
}
