import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { of } from 'rxjs';
import { PanelTaskChangesService } from './panel-task-changes.service';
import { TaskBulkActionService } from '../../tasks/task-bulk-action.service';
import { DateService } from '../../../core/date/date.service';
import { DEFAULT_TASK, TaskCopy } from '../../tasks/task.model';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  moveProjectTaskToBacklogListAuto,
  moveProjectTaskToRegularListAuto,
} from '../../project/store/project.actions';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import {
  selectTaskById,
  selectTaskByIdWithSubTaskData,
} from '../../tasks/store/task.selectors';

describe('PanelTaskChangesService', () => {
  let service: PanelTaskChangesService;
  let dispatchSpy: jasmine.Spy;
  let scheduleForSpy: jasmine.Spy;
  let entities: Record<string, TaskCopy>;

  const t = (id: string, overrides: Partial<TaskCopy> = {}): TaskCopy =>
    ({
      ...DEFAULT_TASK,
      id,
      title: id,
      projectId: 'p1',
      ...overrides,
    }) as TaskCopy;

  const setTasks = (...tasks: TaskCopy[]): void => {
    entities = Object.fromEntries(tasks.map((task) => [task.id, task]));
  };

  const dispatched = (): any[] => dispatchSpy.calls.allArgs().map(([action]) => action);

  beforeEach(() => {
    setTasks();
    dispatchSpy = jasmine.createSpy('dispatch');
    scheduleForSpy = jasmine.createSpy('scheduleFor').and.resolveTo();
    const selectSpy = jasmine
      .createSpy('select')
      .and.callFake((selector: unknown, props: { id: string }) => {
        const task = entities[props.id];
        if (selector === selectTaskByIdWithSubTaskData) {
          return of(task ? { ...task, subTasks: [] } : undefined);
        }
        if (selector === selectTaskById) {
          return of(task);
        }
        return of(undefined);
      });

    TestBed.configureTestingModule({
      providers: [
        PanelTaskChangesService,
        { provide: Store, useValue: { dispatch: dispatchSpy, select: selectSpy } },
        { provide: TaskBulkActionService, useValue: { scheduleFor: scheduleForSpy } },
        {
          provide: DateService,
          useValue: {
            todayStr: () => '2026-09-12',
            getStartOfNextDayDiffMs: () => 0,
          },
        },
      ],
    });
    service = TestBed.inject(PanelTaskChangesService);
  });

  describe('applyDateChanges', () => {
    it('passes the logical day to scheduleFor unchanged for a timed task (#12616)', async () => {
      // 02:00 on Sep 15 is the late night of Sep 14 with the panel's 04:00 day
      // start. Moving the task to Today (logical Sep 12) must reach scheduleFor
      // as Sep 12: scheduleFor moves a timed task whose time is before the day
      // start to Sep 13 itself. Pre-shifting here landed it on Sep 14.
      const timed = t('a', { dueWithTime: new Date(2026, 8, 15, 2, 0).getTime() });
      setTasks(timed);

      await service.applyDateChanges(['a'], () => ({ scheduleDay: '2026-09-12' }));

      expect(scheduleForSpy).toHaveBeenCalledOnceWith(
        { date: dateStrToUtcDate('2026-09-12'), time: null, remindOption: null },
        [timed],
      );
    });

    it('groups tasks by the planned day, keeping their order', async () => {
      const a = t('a');
      const b = t('b');
      const c = t('c');
      setTasks(a, b, c);

      await service.applyDateChanges(['a', 'b', 'c'], (task) => ({
        scheduleDay: task.id === 'c' ? '2026-09-13' : '2026-09-12',
      }));

      expect(scheduleForSpy.calls.allArgs()).toEqual([
        [
          { date: dateStrToUtcDate('2026-09-12'), time: null, remindOption: null },
          [a, b],
        ],
        [{ date: dateStrToUtcDate('2026-09-13'), time: null, remindOption: null }, [c]],
      ]);
    });

    it('reads each task again and asks for its changes', async () => {
      const fresh = t('a', { tagIds: ['x'] });
      setTasks(fresh);
      const changesFor = jasmine
        .createSpy('changesFor')
        .and.returnValue({ scheduleDay: '2026-09-12' });

      await service.applyDateChanges(['a'], changesFor);

      expect(changesFor).toHaveBeenCalledOnceWith(fresh);
    });

    it('skips tasks without changes and tasks that are gone', async () => {
      setTasks(t('a'));

      await service.applyDateChanges(['a', 'gone'], () => null);

      expect(scheduleForSpy).not.toHaveBeenCalled();
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('schedules before it sets a deadline for today', async () => {
      setTasks(t('a'));
      let dispatchesWhileScheduling = -1;
      scheduleForSpy.and.callFake(() => {
        dispatchesWhileScheduling = dispatchSpy.calls.count();
        return Promise.resolve();
      });

      await service.applyDateChanges(['a'], () => ({
        scheduleDay: '2026-09-12',
        deadlineDay: '2026-09-12',
      }));

      expect(dispatchesWhileScheduling).toBe(0);
      expect(dispatched()).toEqual([
        jasmine.objectContaining({
          type: TaskSharedActions.setDeadline.type,
          taskId: 'a',
          deadlineDay: '2026-09-12',
          isSkipSnack: true,
          autoPlanToday: '2026-09-12',
          autoPlanStartOfNextDayDiffMs: 0,
        }),
      ]);
    });

    it('sets a later deadline without the auto-plan fields', async () => {
      setTasks(t('a'));

      await service.applyDateChanges(['a'], () => ({ deadlineDay: '2026-09-20' }));

      expect(dispatched()).toEqual([
        jasmine.objectContaining({
          type: TaskSharedActions.setDeadline.type,
          taskId: 'a',
          deadlineDay: '2026-09-20',
          isSkipSnack: true,
        }),
      ]);
      expect('autoPlanToday' in dispatched()[0]).toBeFalse();
    });

    it('removes a deadline when the panel asks for it', async () => {
      setTasks(t('a', { deadlineDay: '2026-09-12' }));

      await service.applyDateChanges(['a'], () => ({ isRemoveDeadline: true }));

      expect(dispatched()).toEqual([
        jasmine.objectContaining({
          type: TaskSharedActions.removeDeadline.type,
          taskId: 'a',
          isSkipSnack: true,
        }),
      ]);
    });
  });

  describe('applyTaskChanges', () => {
    it('moves a task to another project with its subtask data', async () => {
      const task = t('a');
      setTasks(task);

      await service.applyTaskChanges(task, { projectId: 'p2' });

      expect(dispatched()).toEqual([
        jasmine.objectContaining({
          type: TaskSharedActions.moveToOtherProject.type,
          targetProjectId: 'p2',
        }),
      ]);
      expect(dispatched()[0].task.id).toBe('a');
    });

    it('moves a subtask parent into or out of the backlog', async () => {
      const child = t('c', { parentId: 'a' });
      setTasks(child);

      await service.applyTaskChanges(child, { backlog: 'moveIn' });
      await service.applyTaskChanges(child, { backlog: 'moveOut' });

      expect(dispatched()[0]).toEqual(
        moveProjectTaskToBacklogListAuto({ taskId: 'a', projectId: 'p1' }),
      );
      expect(dispatched()[1]).toEqual(
        moveProjectTaskToRegularListAuto({
          taskId: 'a',
          projectId: 'p1',
          isMoveToTop: false,
        }),
      );
    });

    it('updates tags (deduped), done and priority in one updateTask', async () => {
      await service.applyTaskChanges(t('a'), {
        tagIds: ['a', 'b', 'a'],
        isDone: true,
        priority: undefined,
      });

      expect(dispatched()).toEqual([
        jasmine.objectContaining({
          type: TaskSharedActions.updateTask.type,
          task: { id: 'a', changes: { tagIds: ['a', 'b'], isDone: true } },
        }),
      ]);
    });

    it('keeps a null priority, which clears it', async () => {
      await service.applyTaskChanges(t('a'), { priority: null });

      expect(dispatched()[0].task.changes).toEqual({ priority: null });
    });

    it('unschedules after other changes', async () => {
      await service.applyTaskChanges(t('a'), {
        tagIds: ['b'],
        isUnschedule: true,
      });

      expect(dispatched().map((action) => action.type)).toEqual([
        TaskSharedActions.updateTask.type,
        TaskSharedActions.unscheduleTask.type,
      ]);
    });

    it('does nothing without changes', async () => {
      await service.applyTaskChanges(t('a'), {});

      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });
});
