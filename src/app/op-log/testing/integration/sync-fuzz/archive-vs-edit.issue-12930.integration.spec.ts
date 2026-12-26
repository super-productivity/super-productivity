import { TestBed } from '@angular/core/testing';
import { ArchiveDbAdapter } from '../../../../core/persistence/archive-db-adapter.service';
import { ArchiveService } from '../../../../features/archive/archive.service';
import { TaskArchiveService } from '../../../../features/archive/task-archive.service';
import { DEFAULT_TASK, Task } from '../../../../features/tasks/task.model';
import { addSubTask } from '../../../../features/tasks/store/task.actions';
import {
  syncTimeSpent,
  TimeTrackingActions,
} from '../../../../features/time-tracking/store/time-tracking.actions';
import { WorkContextType } from '../../../../features/work-context/work-context.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/**
 * #12930: devices B and C change a task that device A archives before any of
 * them syncs. The task stays archived, and the changes end up on it.
 */
const INBOX = 'INBOX_PROJECT';
const DAY = '2026-07-13';
const MINUTE = 60_000;
/** Every durable write of the killed sync; it has no fewer. */
const KILL_WRITES = 14;

type Own = Pick<Task, 'title' | 'notes' | 'timeEstimate' | 'timeSpent'>;

for (const providerId of [undefined, SyncProviderId.Dropbox] as const) {
  describe(`change to a concurrently archived task / ${providerId ?? 'SuperSync'}`, () => {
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

    const archivedOn = (
      device: FuzzDevice,
      id: string,
    ): Promise<Own | 'active' | 'gone'> =>
      harness.as(device, async () => {
        if ((await tasks())[id]) return 'active';
        const db = TestBed.inject(ArchiveDbAdapter);
        const young = await db.loadArchiveYoung();
        const old = await db.loadArchiveOld();
        const task = young?.task.entities[id] ?? old?.task.entities[id];
        if (!task) return 'gone';
        const { title, notes, timeEstimate, timeSpent } = task;
        return { title, notes, timeEstimate, timeSpent };
      });

    const newTask = (id: string): Task => ({
      ...DEFAULT_TASK,
      id,
      title: id,
      projectId: INBOX,
      created: Date.now(),
    });
    const update = (id: string, changes: Partial<Task>): Promise<void> =>
      harness.dispatch(TaskSharedActions.updateTask({ task: { id, changes } }));
    /** The timer's two actions: local state, then the op. */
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
    /** As TaskArchiveOrchestratorService.moveToArchive: write the archive, then dispatch. */
    const archive = async (...ids: string[]): Promise<void> => {
      for (const id of ids) await update(id, { isDone: true, doneOn: Date.now() });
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
    const on = async (device: FuzzDevice, run: () => Promise<void>): Promise<void> => {
      harness.tick();
      await harness.as(device, run);
    };
    const settle = async (order: FuzzDevice[]): Promise<FuzzDevice[]> => {
      for (let round = 0; round < 4; round++) {
        for (const device of order) await harness.sync(device);
      }
      for (const device of order) expect(await harness.sync(device)).toBe(true);
      for (const device of order) {
        expect(await harness.pendingOpCount(device)).toBe(0);
        await harness.restart(device);
      }
      const late = await harness.addDevice('late');
      await harness.sync(late);
      expect(await harness.sync(late)).toBe(true);
      expect(harness.events.filter(({ kind }) => kind !== 'dev-error')).toEqual([]);
      return [...order, late];
    };
    const expectOnAll = async (
      devices: FuzzDevice[],
      id: string,
      expected: Partial<Own>,
    ): Promise<void> => {
      for (const device of devices) {
        expect(await archivedOn(device, id))
          .withContext(`${id} on ${device.name}`)
          .toEqual(jasmine.objectContaining(expected) as unknown as Own);
      }
    };

    beforeEach(async () => {
      harness = await SyncFuzzHarness.create(providerId && { providerId });
      a = await harness.addDevice('A');
      b = await harness.addDevice('B');
      c = await harness.addDevice('C');
      await harness.as(a, async () => {
        for (const id of ['t1', 't2']) {
          await harness.dispatch(
            TaskSharedActions.addTask({
              task: newTask(id),
              workContextId: INBOX,
              workContextType: WorkContextType.PROJECT,
              isAddToBacklog: false,
              isAddToBottom: true,
            }),
          );
        }
        await harness.dispatch(addSubTask({ task: newTask('s1'), parentId: 't2' }));
      });
      for (const device of [a, b, c]) expect(await harness.sync(device)).toBe(true);
    }, 60_000);

    afterEach(() => SyncFuzzHarness.dispose());

    /**
     * A sync that dies at any write must neither lose an edit nor count time
     * twice. The third device syncs before the killed one goes on, so re-sent
     * edits of both can meet. Kills need the file transport.
     */
    for (const killed of providerId ? (['A', 'B', 'C'] as const) : []) {
      for (let atWrite = 1; atWrite <= KILL_WRITES; atWrite++) {
        it(`survives a sync of ${killed} killed at write ${atWrite}`, async () => {
          await on(b, async () => {
            await update('t1', { notes: 'from B' });
            await track('t1', 10);
          });
          await on(c, async () => {
            await update('t1', { title: 'from C' });
            await track('t1', 7);
          });
          await on(a, () => archive('t1'));
          const device = { A: a, B: b, C: c }[killed];
          const [first, last] = [a, b, c].filter((other) => other !== device);
          await harness.sync(first);
          expect(await harness.syncKilled(device, atWrite)).toBe(true);
          await harness.sync(last);

          await expectOnAll(await settle([device, first, last]), 't1', {
            title: 'from C',
            notes: 'from B',
            timeSpent: 17 * MINUTE,
          });
        }, 90_000);
      }
    }

    if (!providerId) {
      it('keeps both changes when one lands on the server during the upload of the other', async () => {
        await on(b, async () => {
          await update('t1', { notes: 'from B' });
          await track('t1', 10);
        });
        await on(c, async () => {
          await update('t1', { title: 'from C' });
          await track('t1', 7);
        });
        await on(a, () => archive('t1'));
        await harness.sync(a);

        // B resolves, but its upload reaches the server only while C uploads.
        const uploadB = b.client.uploadOps.bind(b.client);
        let landB: (() => Promise<unknown>) | undefined;
        b.client.uploadOps = async (...args) => {
          landB ??= () => uploadB(...args);
          throw new Error('offline');
        };
        await harness.sync(b);
        b.client.uploadOps = uploadB;
        expect(harness.events.map(({ kind }) => kind)).toEqual(['sync-error']);
        harness.events.length = 0;
        const uploadC = c.client.uploadOps.bind(c.client);
        c.client.uploadOps = async (...args) => {
          c.client.uploadOps = uploadC;
          await landB!();
          return uploadC(...args);
        };
        await harness.sync(c);
        expect(harness.server.rejections.length).toBeGreaterThan(0);

        await expectOnAll(await settle([c, b, a]), 't1', {
          title: 'from C',
          notes: 'from B',
          timeSpent: 17 * MINUTE,
        });
      }, 90_000);
    }

    for (const withEdit of [false, true]) {
      it(`archives two repeat copies both devices created${withEdit ? ', one of them edited' : ''}`, async () => {
        const addCopies = async (): Promise<void> => {
          for (const id of ['rpt_r1', 'rpt_r2', 'rpt_r3']) {
            await harness.dispatch(
              TaskSharedActions.addTask({
                task: newTask(id),
                workContextId: INBOX,
                workContextType: WorkContextType.PROJECT,
                isAddToBacklog: false,
                isAddToBottom: true,
              }),
            );
          }
        };
        await on(b, addCopies);
        if (withEdit) await on(b, () => update('rpt_r2', { notes: 'from B' }));
        await on(a, addCopies);
        await on(a, () => archive('rpt_r1', 'rpt_r2', 'rpt_r3'));

        const devices = await settle([a, b, c]);
        for (const id of ['rpt_r1', 'rpt_r2', 'rpt_r3']) {
          await expectOnAll(devices, id, { title: id });
        }
        if (withEdit) await expectOnAll(devices, 'rpt_r2', { notes: 'from B' });
      }, 90_000);
    }

    it("keeps a parent's estimate beside the return of its deleted subtask", async () => {
      await on(a, async () => {
        const task = { ...(await tasks())['s1'], subTasks: [] };
        await harness.dispatch(TaskSharedActions.deleteTask({ task }));
      });
      await on(b, () => update('t2', { timeEstimate: 5 * MINUTE }));
      await on(a, () => update('t2', { title: 'from A' }));
      await on(b, () => track('s1', 7));
      for (const device of await settle([b, a, c])) {
        await harness.as(device, async () => {
          expect((await tasks())['t2'].timeEstimate)
            .withContext(device.name)
            .toBe(5 * MINUTE);
        });
      }
    }, 90_000);

    for (const first of ['archive', 'note'] as const) {
      // The archive op of ONE task reads as writes of the fields its snapshot has.
      it(`keeps the first note when the archiving device tracked time, the ${first} syncs first`, async () => {
        await on(a, () => track('t1', 4));
        await on(b, () => update('t1', { notes: 'from B' }));
        await on(a, () => archive('t1'));

        const order = first === 'note' ? [b, a, c] : [a, b, c];
        await expectOnAll(await settle(order), 't1', {
          notes: 'from B',
          timeSpent: 4 * MINUTE,
        });
      }, 90_000);
    }

    it("leaves this device's later edit of another task of the bulk archive alone", async () => {
      await on(b, () => update('t1', { notes: 'from B' }));
      await on(a, () => archive('t1', 't2'));
      await on(a, () =>
        TestBed.inject(TaskArchiveService).updateTask('t2', { title: 'worklog' }),
      );
      const devices = await settle([b, a, c]);
      await expectOnAll(devices, 't1', { notes: 'from B' });
      // The other devices still lose it: their copy comes from the re-sent archive.
      await expectOnAll([a], 't2', { title: 'worklog' });
    }, 90_000);

    it('leaves a task that was restored meanwhile active', async () => {
      await on(b, () => update('t1', { notes: 'from B' }));
      await on(a, async () => {
        await archive('t1');
        const db = TestBed.inject(ArchiveDbAdapter);
        const task = (await db.loadArchiveYoung())!.task.entities['t1']!;
        await harness.dispatch(TaskSharedActions.restoreTask({ task, subTasks: [] }));
      });
      for (const device of await settle([a, b, c])) {
        expect(await archivedOn(device, 't1'))
          .withContext(device.name)
          .toBe('active');
      }
    }, 90_000);

    for (const first of ['restore', 'edit'] as const) {
      it(`a task restored before the edit arrives stays active with it, the ${first} syncs first`, async () => {
        await on(b, async () => {
          await update('t1', { notes: 'from B' });
          await track('t1', 10);
        });
        await on(a, () => archive('t1'));
        await harness.sync(a);
        await on(a, async () => {
          const db = TestBed.inject(ArchiveDbAdapter);
          const task = (await db.loadArchiveYoung())!.task.entities['t1']!;
          await harness.dispatch(TaskSharedActions.restoreTask({ task, subTasks: [] }));
          await update('t1', { title: 'from A' });
          await track('t1', 2);
          await update('t1', { isDone: true });
        });
        const order = first === 'edit' ? [b, a, c] : [a, b, c];
        for (const device of await settle(order)) {
          await harness.as(device, async () => {
            const task = (await tasks())['t1'];
            expect(task).withContext(device.name).toBeDefined();
            expect(task?.title).withContext(device.name).toBe('from A');
            expect(task?.isDone).withContext(device.name).toBe(true);
            // A restore that is on the server already ends the archiving.
            if (first === 'edit') {
              expect(task?.notes).withContext(device.name).toBe('from B');
              expect(task?.timeSpent)
                .withContext(device.name)
                .toBe(12 * MINUTE);
            }
            const young = await TestBed.inject(ArchiveDbAdapter).loadArchiveYoung();
            expect(young?.task.ids ?? [])
              .withContext(device.name)
              .not.toContain('t1');
          });
        }
      }, 90_000);
    }

    const orders = {
      ['A, B, C']: () => [a, b, c],
      ['A, C, B']: () => [a, c, b],
      ['B, A, C']: () => [b, a, c],
      ['B, C, A']: () => [b, c, a],
      ['C, A, B']: () => [c, a, b],
      ['C, B, A']: () => [c, b, a],
    };

    for (const [name, order] of Object.entries(orders)) {
      for (const archiving of ['before', 'after'] as const) {
        it(`keeps both devices' changes, archived ${archiving} them / ${name}`, async () => {
          if (archiving === 'before') await on(a, () => archive('t1', 't2'));
          await on(b, async () => {
            await update('t1', { notes: 'from B', timeEstimate: 5 * MINUTE });
            await track('t1', 10);
            await track('s1', 3);
          });
          await on(c, async () => {
            await update('t1', { title: 'from C' });
            await track('t1', 7);
            await track('s1', 4);
          });
          if (archiving === 'after') await on(a, () => archive('t1', 't2'));

          const devices = await settle(order());
          await expectOnAll(devices, 't1', {
            title: 'from C',
            notes: 'from B',
            timeEstimate: 5 * MINUTE,
            timeSpent: 17 * MINUTE,
          });
          await expectOnAll(devices, 's1', { timeSpent: 7 * MINUTE });
          await expectOnAll(devices, 't2', { timeSpent: 7 * MINUTE });
        }, 90_000);
      }

      it(`keeps the changes of a device that archived the task too / ${name}`, async () => {
        await on(b, () => track('t1', 10));
        await on(c, async () => {
          await update('t1', { notes: 'from C' });
          await track('t1', 7);
          await archive('t1');
        });
        await on(a, () => archive('t1', 't2'));

        const devices = await settle(order());
        await expectOnAll(devices, 't1', {
          notes: 'from C',
          timeSpent: 17 * MINUTE,
        });
      }, 90_000);

      it(`keeps the newer of two titles / ${name}`, async () => {
        await on(b, () => update('t1', { title: 'older' }));
        await on(a, async () => {
          await update('t1', { title: 'newer' });
          await archive('t1');
        });

        await expectOnAll(await settle(order()), 't1', { title: 'newer' });
      }, 90_000);
    }
  });
}
