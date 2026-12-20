import { Injector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { DateService } from '../../../../core/date/date.service';
import { GlobalTrackingIntervalService } from '../../../../core/global-tracking-interval/global-tracking-interval.service';
import { AddTasksForTomorrowService } from '../../../../features/add-tasks-for-tomorrow/add-tasks-for-tomorrow.service';
import { PlannerActions } from '../../../../features/planner/store/planner.actions';
import { TaskRepeatCfgService } from '../../../../features/task-repeat-cfg/task-repeat-cfg.service';
import { Task } from '../../../../features/tasks/task.model';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { dateStrToUtcDate } from '../../../../util/date-str-to-utc-date';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { executeIntent, Intent, SETUP_INTENTS, viewOf } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const TASK_ID = 't3';
const PLANNED_DAY = '2099-01-05';
const APPOINTMENT = new Date(2099, 0, 20, 10, 0).getTime();

/** The day change as the app runs it, on the current device. */
const startDay = async (day: string): Promise<void> => {
  const date = dateStrToUtcDate(day);
  const injector = Injector.create({
    parent: TestBed.inject(Injector),
    providers: [
      { provide: AddTasksForTomorrowService },
      {
        provide: TaskRepeatCfgService,
        useValue: { getAllUnprocessedRepeatableTasks$: () => of([]) },
      },
      { provide: GlobalTrackingIntervalService, useValue: { todayDateStr$: of(day) } },
      {
        provide: DateService,
        useValue: {
          todayStr: () => day,
          getLogicalTodayDate: () => date,
          getStartOfNextDayDiffMs: () => 0,
        },
      },
    ],
  });
  await injector.get(AddTasksForTomorrowService).addAllDueToday();
};

/**
 * #12072: a task is planned for a day on every device. Offline, the desktop
 * edits it, and the phone later gives it a time on another day. The desktop
 * resolves the conflict to the phone's time but keeps the task in the planner
 * list of the old day. When that day starts, the task must keep its time and
 * reminder.
 */
describe('#12072 a timed task still listed on its old planner day', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  for (const providerId of [undefined, SyncProviderId.Dropbox]) {
    for (const isDesktopFirst of [true, false]) {
      it(`keeps its time when the old day starts (${providerId ?? 'SuperSync'}, ${isDesktopFirst ? 'desktop' : 'phone'} syncs first)`, async () => {
        const harness = await SyncFuzzHarness.create(providerId && { providerId });
        const desktop = await harness.addDevice('D');
        const phone = await harness.addDevice('P');
        const run = async (device: FuzzDevice, i: Intent): Promise<void> => {
          harness.tick();
          await harness.as(device, () => executeIntent(harness, i));
        };
        const task = async (): Promise<Task> =>
          viewOf(await harness.state()).tasks.find((t) => t.id === TASK_ID) as Task;
        const schedule = (device: FuzzDevice): Promise<unknown> =>
          harness.as(device, async () => {
            const { dueDay, dueWithTime, remindAt } = await task();
            return { dueDay: dueDay ?? null, dueWithTime, remindAt };
          });

        for (const i of SETUP_INTENTS) await run(desktop, i);
        await harness.as(desktop, async () =>
          harness.dispatch(
            PlannerActions.planTaskForDay({ task: await task(), day: PLANNED_DAY }),
          ),
        );
        await harness.sync(desktop);
        await harness.sync(phone);

        await run(desktop, ['renameTask', TASK_ID, 'renamed on desktop']);
        harness.tick();
        await harness.as(phone, async () =>
          harness.dispatch(
            TaskSharedActions.scheduleTaskWithTime({
              task: await task(),
              dueWithTime: APPOINTMENT,
              remindAt: APPOINTMENT,
              isMoveToBacklog: false,
            }),
          ),
        );
        const order = isDesktopFirst ? [desktop, phone] : [phone, desktop];
        const syncAll = async (): Promise<void> => {
          for (let round = 0; round < 3; round++) {
            harness.tick();
            for (const device of order) await harness.sync(device);
          }
        };
        await syncAll();
        const reinstalled = await harness.addDevice('N');
        await harness.sync(reinstalled);
        await harness.restart(desktop);

        const schedules = async (): Promise<unknown> => ({
          desktop: await schedule(desktop),
          phone: await schedule(phone),
          reinstalled: await schedule(reinstalled),
        });
        const kept = { dueDay: null, dueWithTime: APPOINTMENT, remindAt: APPOINTMENT };
        const everyone = { desktop: kept, phone: kept, reinstalled: kept };
        expect(await schedules())
          .withContext('before the old day')
          .toEqual(everyone);

        for (const device of [desktop, phone, reinstalled]) {
          harness.tick();
          await harness.as(device, () => startDay(PLANNED_DAY));
        }
        await syncAll();
        await harness.sync(reinstalled);
        expect(await schedules())
          .withContext('on the old day')
          .toEqual(everyone);
        expect(harness.events).toEqual([]);
      }, 20_000);
    }
  }
});
