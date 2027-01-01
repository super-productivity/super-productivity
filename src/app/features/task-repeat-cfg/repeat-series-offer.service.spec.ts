import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { RepeatSeriesOfferService } from './repeat-series-offer.service';
import { SnackService } from '../../core/snack/snack.service';
import { SnackParams } from '../../core/snack/snack.model';
import { TaskMultiSelectService } from '../tasks/task-multi-select.service';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from './task-repeat-cfg.model';
import { TASK_REPEAT_CFG_FEATURE_NAME } from './store/task-repeat-cfg.selectors';
import { updateTaskRepeatCfg } from './store/task-repeat-cfg.actions';
import { Action } from '@ngrx/store';
import { Task, TaskReminderOptionId } from '../tasks/task.model';
import { T } from '../../t.const';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { TranslateService } from '@ngx-translate/core';

const cfg = (partial: Partial<TaskRepeatCfg> = {}): TaskRepeatCfg => ({
  ...DEFAULT_TASK_REPEAT_CFG,
  id: 'cfg1',
  ...partial,
});

const stateWith = (c: TaskRepeatCfg | null): object => ({
  [TASK_REPEAT_CFG_FEATURE_NAME]: {
    ids: c ? [c.id] : [],
    entities: c ? { [c.id]: c } : {},
  },
  tag: {
    ids: ['a', 'b'],
    entities: { a: { id: 'a', title: 'Home' }, b: { id: 'b', title: 'Urgent' } },
  },
});

// local time, as the schedule dialog passes it
const at = (hours: number, minutes: number): number =>
  new Date(2026, 5, 15, hours, minutes).getTime();

const task = (partial: Partial<Task> = {}): Task =>
  ({
    id: 't1',
    repeatCfgId: 'cfg1',
    parentId: undefined,
    tagIds: [],
    ...partial,
  }) as Task;

describe('RepeatSeriesOfferService', () => {
  let service: RepeatSeriesOfferService;
  let store: MockStore;
  let snackService: jasmine.SpyObj<SnackService>;
  let isSuppressed: boolean;
  let dateTimeFormat: jasmine.SpyObj<DateTimeFormatService>;

  const lastSnack = (): SnackParams =>
    snackService.open.calls.mostRecent().args[0] as SnackParams;

  const setup = (c: TaskRepeatCfg | null): void => {
    store.setState(stateWith(c));
    spyOn(store, 'dispatch');
  };

  beforeEach(() => {
    isSuppressed = false;
    snackService = jasmine.createSpyObj('SnackService', ['open', 'closeIfShowing']);
    dateTimeFormat = jasmine.createSpyObj('DateTimeFormatService', ['formatTime']);
    dateTimeFormat.formatTime.and.returnValue('9:30 AM');
    TestBed.configureTestingModule({
      providers: [
        RepeatSeriesOfferService,
        provideMockStore({ initialState: stateWith(null) }),
        { provide: SnackService, useValue: snackService },
        { provide: DateTimeFormatService, useValue: dateTimeFormat },
        {
          provide: TranslateService,
          useValue: { instant: (key: string) => `translated:${key}` },
        },
        {
          provide: TaskMultiSelectService,
          useValue: { isBulkFeedbackSuppressed: () => isSuppressed },
        },
      ],
    });
    service = TestBed.inject(RepeatSeriesOfferService);
    store = TestBed.inject(MockStore);
  });

  describe('offerTagChange', () => {
    it('offers to add a tag to the series and applies only that tag on click', () => {
      setup(cfg({ tagIds: ['a'] }));
      service.offerTagChange(task({ tagIds: ['a'] }), ['a', 'b']);

      expect(lastSnack().msg).toBe(T.F.TASK_REPEAT.SNACK_TAGS_THIS_OCCURRENCE);
      expect(lastSnack().translateParams).toEqual({ tags: '+Urgent' });
      expect(lastSnack().actionStr).toBe(T.F.TASK_REPEAT.SNACK_USE_FROM_NOW_ON);
      // long enough to notice and reach: missing it means the tag is "lost" again
      expect(lastSnack().config?.duration).toBe(8000);

      // series gained 'x' elsewhere before the click: it must survive
      store.setState(stateWith(cfg({ tagIds: ['a', 'x'] })));
      (lastSnack().actionFn as () => void)();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: { id: 'cfg1', changes: { tagIds: ['a', 'x', 'b'] } },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('offers removing a series tag', () => {
      setup(cfg({ tagIds: ['a', 'b'] }));
      service.offerTagChange(task({ tagIds: ['a', 'b'] }), ['a']);
      expect(lastSnack().translateParams).toEqual({ tags: '−Urgent' });
      (lastSnack().actionFn as () => void)();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: { id: 'cfg1', changes: { tagIds: ['a'] } },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    // each snack replaces the previous one, so the last offer must carry both
    it('offers both tags when two are added in a row', () => {
      setup(cfg({ tagIds: [] }));
      service.offerTagChange(task({ tagIds: [] }), ['a']);
      service.offerTagChange(task({ tagIds: ['a'] }), ['a', 'b']);
      (lastSnack().actionFn as () => void)();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: { id: 'cfg1', changes: { tagIds: ['a', 'b'] } },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('still merges a change made while the offer is on screen', () => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2026, 0, 1, 9, 0, 0));
      setup(cfg({ tagIds: [] }));
      service.offerTagChange(task({ tagIds: [] }), ['a']);
      jasmine.clock().tick(5000);
      service.offerTagChange(task({ tagIds: ['a'] }), ['a', 'b']);
      jasmine.clock().uninstall();

      expect(lastSnack().translateParams).toEqual({ tags: '+Home, +Urgent' });
    });

    // an offer the user let expire was a "no": that change stays a one-off
    it('does not carry over a change whose offer expired', () => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2026, 0, 1, 9, 0, 0));
      setup(cfg({ tagIds: [] }));
      service.offerTagChange(task({ tagIds: [] }), ['a']);
      jasmine.clock().tick(8001);
      service.offerTagChange(task({ tagIds: ['a'] }), ['a', 'b']);
      (lastSnack().actionFn as () => void)();
      jasmine.clock().uninstall();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: { id: 'cfg1', changes: { tagIds: ['b'] } },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('keeps the series reminder unset for a series without a time', () => {
      setup(cfg({ startTime: undefined, remindAt: TaskReminderOptionId.AtStart }));
      service.offerTimeChange(task(), at(14, 0), TaskReminderOptionId.DoNotRemind);
      // no reminder is nothing to announce
      expect(lastSnack().msg).toBe(T.F.TASK_REPEAT.SNACK_TIME_THIS_OCCURRENCE);
      (lastSnack().actionFn as () => void)();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: 'cfg1',
            changes: { startTime: '14:00', remindAt: TaskReminderOptionId.DoNotRemind },
          },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('does not carry tag changes over from another occurrence', () => {
      setup(cfg({ tagIds: [] }));
      service.offerTagChange(task({ id: 'yesterday', tagIds: [] }), ['a']);
      service.offerTagChange(task({ tagIds: [] }), ['b']);
      (lastSnack().actionFn as () => void)();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: { id: 'cfg1', changes: { tagIds: ['b'] } },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('withdraws the offer after a tag is added and removed again', () => {
      setup(cfg({ tagIds: [] }));
      service.offerTagChange(task({ tagIds: [] }), ['a']);
      snackService.open.calls.reset();
      expect(snackService.closeIfShowing).not.toHaveBeenCalled();
      service.offerTagChange(task({ tagIds: ['a'] }), []);
      expect(snackService.open).not.toHaveBeenCalled();
      expect(snackService.closeIfShowing).toHaveBeenCalledOnceWith(
        T.F.TASK_REPEAT.SNACK_TAGS_THIS_OCCURRENCE,
      );
    });

    it('stays silent when the series already has the change', () => {
      setup(cfg({ tagIds: ['a', 'b'] }));
      service.offerTagChange(task({ tagIds: ['a'] }), ['a', 'b']);
      expect(snackService.open).not.toHaveBeenCalled();
    });

    it('stays silent for non-repeating tasks, subtasks and a missing series', () => {
      setup(cfg());
      service.offerTagChange(task({ repeatCfgId: undefined }), ['b']);
      service.offerTagChange(task({ parentId: 'p1' }), ['b']);
      service.offerTagChange(task({ repeatCfgId: 'gone' }), ['b']);
      expect(snackService.open).not.toHaveBeenCalled();
    });

    it('stays silent during a bulk action', () => {
      setup(cfg());
      isSuppressed = true;
      service.offerTagChange(task(), ['b']);
      expect(snackService.open).not.toHaveBeenCalled();
    });

    it('does nothing on click when the series was deleted meanwhile', () => {
      setup(cfg());
      service.offerTagChange(task(), ['b']);
      store.setState(stateWith(null));
      (lastSnack().actionFn as () => void)();
      expect(store.dispatch).not.toHaveBeenCalled();
    });
  });

  describe('offerTimeChange', () => {
    it('offers a new time and applies time plus reminder to the series', () => {
      setup(cfg());
      service.offerTimeChange(task(), at(9, 30), TaskReminderOptionId.m10);

      // the time as the user's locale shows it, e.g. 12-hour in en-US
      expect(dateTimeFormat.formatTime).toHaveBeenCalledWith(at(9, 30));
      expect(lastSnack().msg).toBe(T.F.TASK_REPEAT.SNACK_TIME_REMINDER_THIS_OCCURRENCE);
      expect(lastSnack().translateParams).toEqual({
        time: '9:30 AM',
        reminder: `translated:${T.F.TASK.D_SCHEDULE_TASK.RO_10M}`,
      });
      expect(lastSnack().actionStr).toBe(T.F.TASK_REPEAT.SNACK_USE_FROM_NOW_ON);
      expect(lastSnack().config?.duration).toBe(8000);
      (lastSnack().actionFn as () => void)();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: 'cfg1',
            changes: { startTime: '9:30', remindAt: TaskReminderOptionId.m10 },
          },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('stores a long lead as the longest lead a series supports, and says so', () => {
      setup(cfg());
      service.offerTimeChange(task(), at(9, 30), TaskReminderOptionId.d1);

      expect(lastSnack().translateParams?.['reminder']).toBe(
        `translated:${T.F.TASK.D_SCHEDULE_TASK.RO_1H}`,
      );
      (lastSnack().actionFn as () => void)();
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: 'cfg1',
            changes: { startTime: '9:30', remindAt: TaskReminderOptionId.h1 },
          },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    it('names only the time when the series already has that reminder', () => {
      setup(cfg({ startTime: '9:00', remindAt: TaskReminderOptionId.m10 }));
      service.offerTimeChange(task(), at(9, 30), TaskReminderOptionId.m10);

      expect(lastSnack().msg).toBe(T.F.TASK_REPEAT.SNACK_TIME_THIS_OCCURRENCE);
      expect(lastSnack().translateParams).toEqual({ time: '9:30 AM' });
    });

    it('stays silent when time and reminder match the series', () => {
      setup(cfg({ startTime: '09:05', remindAt: TaskReminderOptionId.AtStart }));
      service.offerTimeChange(task(), at(9, 5), TaskReminderOptionId.AtStart);
      expect(snackService.open).not.toHaveBeenCalled();
    });

    // the dialog preselects "no reminder" once an occurrence's reminder was dismissed
    it('keeps the series reminder when the occurrence has none', () => {
      setup(cfg({ startTime: '9:00', remindAt: TaskReminderOptionId.AtStart }));
      service.offerTimeChange(task(), at(9, 0), TaskReminderOptionId.DoNotRemind);
      expect(snackService.open).not.toHaveBeenCalled();

      service.offerTimeChange(task(), at(14, 0), TaskReminderOptionId.DoNotRemind);
      expect(lastSnack().msg).toBe(T.F.TASK_REPEAT.SNACK_TIME_THIS_OCCURRENCE);
      (lastSnack().actionFn as () => void)();
      expect(store.dispatch).toHaveBeenCalledOnceWith(
        updateTaskRepeatCfg({
          taskRepeatCfg: {
            id: 'cfg1',
            changes: { startTime: '14:00', remindAt: TaskReminderOptionId.AtStart },
          },
          isAskToUpdateAllTaskInstances: false,
        }),
      );
    });

    // the time alone would read as no change: the series has it already
    it('names the reminder when only the reminder differs', () => {
      setup(cfg({ startTime: '9:05', remindAt: TaskReminderOptionId.AtStart }));
      service.offerTimeChange(task(), at(9, 5), TaskReminderOptionId.m10);
      expect(snackService.open).toHaveBeenCalledTimes(1);
      // naming the unchanged time would hide what actually differs
      expect(lastSnack().msg).toBe(T.F.TASK_REPEAT.SNACK_REMINDER_THIS_OCCURRENCE);
      expect(lastSnack().translateParams?.['reminder']).toBe(
        `translated:${T.F.TASK.D_SCHEDULE_TASK.RO_10M}`,
      );
    });
  });

  describe('offerNotesChange', () => {
    const setTasks = (c: TaskRepeatCfg, tasks: Task[]): void =>
      store.setState({
        ...stateWith(c),
        tasks: {
          ids: tasks.map((t) => t.id),
          entities: Object.fromEntries(tasks.map((t) => [t.id, t])),
        },
      });
    const changesOf = (c: TaskRepeatCfg): Action =>
      updateTaskRepeatCfg({
        taskRepeatCfg: { id: c.id, changes: { notes: c.notes } },
        isAskToUpdateAllTaskInstances: false,
      });

    it('offers the first edit and applies the notes as they are on click, unticked', () => {
      const c = cfg({ notes: '- [ ] Milk' });
      setup(c);
      service.offerNotesChange(task({ notes: '- [ ] Milk' }), '- [ ] Milk\n- [ ] Tea');

      expect(lastSnack().msg).toBe(T.F.TASK_REPEAT.SNACK_NOTES_THIS_OCCURRENCE);
      expect(lastSnack().actionStr).toBe(T.F.TASK_REPEAT.SNACK_USE_FROM_NOW_ON);

      setTasks(c, [task({ notes: '- [x] Milk\n- [ ] Tea\n- [ ] Rice' })]);
      (lastSnack().actionFn as () => void)();

      expect(store.dispatch).toHaveBeenCalledOnceWith(
        changesOf(cfg({ notes: '- [ ] Milk\n- [ ] Tea\n- [ ] Rice' })),
      );
    });

    it('still offers after the checklist button, which adds an empty item', () => {
      setup(cfg({ notes: undefined }));
      service.offerNotesChange(task({ notes: undefined }), '- [ ] ');
      expect(snackService.open).not.toHaveBeenCalled();

      service.offerNotesChange(task({ notes: '- [ ] ' }), '- [ ] Milk');
      expect(snackService.open).toHaveBeenCalledTimes(1);
    });

    it('stays quiet for ticks, clearing them, further edits and the series notes', () => {
      setup(cfg({ notes: '- [ ] Milk' }));
      service.offerNotesChange(task({ notes: '- [ ] Milk' }), '- [x] Milk');
      service.offerNotesChange(task({ notes: '- [x] Milk' }), '');
      service.offerNotesChange(task({ notes: 'My own' }), 'My own, longer');
      service.offerNotesChange(task({ notes: '- [x] Milk' }), '- [ ] Milk\n');
      service.offerNotesChange(task({ notes: '', repeatCfgId: undefined }), 'New');

      expect(snackService.open).not.toHaveBeenCalled();
    });
  });
});
