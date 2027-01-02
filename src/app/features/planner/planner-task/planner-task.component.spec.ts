import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import {
  ComponentRef,
  createComponent,
  EnvironmentInjector,
  NO_ERRORS_SCHEMA,
  signal,
  WritableSignal,
} from '@angular/core';
import { provideTranslateService } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import { PlannerTaskComponent } from './planner-task.component';
import { TaskService } from '../../tasks/task.service';
import { TaskSchedulingService } from '../../tasks/task-scheduling.service';
import { DEFAULT_TASK, TaskCopy, TaskReminderOptionId } from '../../tasks/task.model';
import { DoneToggleComponent } from '../../../ui/done-toggle/done-toggle.component';
import { MsToStringPipe } from '../../../ui/duration/ms-to-string.pipe';
import { RenderLinksPipe } from '../../../ui/pipes/render-links.pipe';
import { TranslatePipe } from '@ngx-translate/core';
import { GlobalConfigService } from '../../config/global-config.service';
import { MatDialog } from '@angular/material/dialog';
import { Action, Store } from '@ngrx/store';
import { DateService } from '../../../core/date/date.service';
import { findSpringForwardSunday } from '../../tasks/dst.test-helper';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { DateAdapter } from '@angular/material/core';
import { TaskMultiSelectService } from '../../tasks/task-multi-select.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../config/default-global-config.const';
import { PlannerActions } from '../store/planner.actions';
import { plannerInitialState, plannerReducer } from '../store/planner.reducer';
import {
  moveTaskDownInTodayList,
  moveTaskToBottomInTodayList,
  moveTaskToTopInTodayList,
  moveTaskUpInTodayList,
} from '../../work-context/store/work-context-meta.actions';
import { WorkContextType } from '../../work-context/work-context.model';
import { TODAY_TAG } from '../../tag/tag.const';
import { InlineInputComponent } from '../../../ui/inline-input/inline-input.component';

const makeTask = (overrides: Partial<TaskCopy> = {}): TaskCopy =>
  ({
    ...DEFAULT_TASK,
    projectId: 'p1',
    id: 't1',
    parentId: null,
    ...overrides,
  }) as TaskCopy;

describe('PlannerTaskComponent', () => {
  let currentTaskId: WritableSignal<string | null>;
  let taskServiceMock: {
    toggleDoneWithAnimation: jasmine.Spy;
    scheduleForTodayById: jasmine.Spy;
  };
  let taskSchedulingMock: { scheduleTask: jasmine.Spy };
  let storeMock: jasmine.SpyObj<Store>;
  let matDialogMock: jasmine.SpyObj<MatDialog>;
  let config: typeof DEFAULT_GLOBAL_CONFIG;
  let logicalToday: Date;
  let startOfNextDayDiffMs: number;
  let firstDayOfWeek: number;
  let multiSelectMock: {
    selectedIds: WritableSignal<Set<string>>;
    isActive: WritableSignal<boolean>;
    isTouchSelectionMode: WritableSignal<boolean>;
    toggle: jasmine.Spy;
    selectRange: jasmine.Spy;
    clear: jasmine.Spy;
    has: jasmine.Spy;
    requestMenuOpen: jasmine.Spy;
    removeWhenUnrendered: jasmine.Spy;
    findLiveRowEl: jasmine.Spy;
  };

  const create = (
    task: TaskCopy,
    focusable = false,
    day?: string,
  ): {
    fixture: ComponentFixture<PlannerTaskComponent>;
    component: PlannerTaskComponent;
  } => {
    const fixture = TestBed.createComponent(PlannerTaskComponent);
    fixture.componentRef.setInput('task', task);
    fixture.componentRef.setInput('focusable', focusable);
    fixture.componentRef.setInput('day', day);
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance };
  };

  beforeEach(() => {
    currentTaskId = signal<string | null>(null);
    taskServiceMock = {
      ...jasmine.createSpyObj('TaskService', [
        'setSelectedId',
        'setCurrentId',
        'scheduleForTodayById',
        'remove',
        'toggleDoneWithAnimation',
        'update',
      ]),
      currentTaskId,
      getByIdLive$: () => of(null),
      getByIdWithSubTaskData$: () => of(null),
    };
    taskSchedulingMock = jasmine.createSpyObj('TaskSchedulingService', ['scheduleTask']);
    config = DEFAULT_GLOBAL_CONFIG;
    logicalToday = new Date(2026, 8, 12);
    startOfNextDayDiffMs = 0;
    firstDayOfWeek = 1;
    storeMock = jasmine.createSpyObj('Store', ['dispatch', 'selectSignal']);
    matDialogMock = jasmine.createSpyObj('MatDialog', ['open']);
    multiSelectMock = {
      selectedIds: signal(new Set<string>()),
      isActive: signal(false),
      isTouchSelectionMode: signal(false),
      toggle: jasmine.createSpy('toggle'),
      selectRange: jasmine.createSpy('selectRange'),
      clear: jasmine.createSpy('clear'),
      has: jasmine.createSpy('has').and.returnValue(false),
      requestMenuOpen: jasmine.createSpy('requestMenuOpen'),
      removeWhenUnrendered: jasmine.createSpy('removeWhenUnrendered'),
      findLiveRowEl: jasmine.createSpy('findLiveRowEl').and.returnValue(null),
    };

    TestBed.configureTestingModule({
      imports: [PlannerTaskComponent],
      schemas: [NO_ERRORS_SCHEMA],
      providers: [
        provideTranslateService(),
        { provide: TaskService, useValue: taskServiceMock },
        { provide: TaskSchedulingService, useValue: taskSchedulingMock },
        {
          provide: GlobalConfigService,
          useValue: {
            cfg: () => config,
            appFeatures: () => ({ isTimeTrackingEnabled: true }),
          },
        },
        { provide: MatDialog, useValue: matDialogMock },
        { provide: Store, useValue: storeMock },
        {
          provide: DateService,
          useValue: {
            getLogicalTodayDate: () => new Date(logicalToday),
            todayStr: () => '2026-09-12',
            isToday: (date: number) => getDbDateStr(date) === '2026-09-12',
            getStartOfNextDayDiffMs: () => startOfNextDayDiffMs,
          },
        },
        {
          provide: DateAdapter,
          useValue: {
            getFirstDayOfWeek: () => firstDayOfWeek,
            getDayOfWeek: (date: Date) => date.getDay(),
          },
        },
        { provide: TaskMultiSelectService, useValue: multiSelectMock },
      ],
    });

    // Isolate the component from its heavyweight child components (tag-list etc.)
    // so the spec exercises PlannerTaskComponent's OWN template bindings without
    // needing the full Store/service graph. Child elements become unknown tags
    // (ignored via NO_ERRORS_SCHEMA); the pipes used in the template are kept.
    TestBed.overrideComponent(PlannerTaskComponent, {
      set: {
        // `done-toggle` stays REAL: the planner's modifier-click behaviour is a
        // property of how this template configures that shared component, so
        // stubbing it would test nothing (see the spec at the bottom).
        // Inline estimates also need the real input and its duration value accessor.
        imports: [
          DoneToggleComponent,
          InlineInputComponent,
          MsToStringPipe,
          RenderLinksPipe,
          TranslatePipe,
        ],
        schemas: [NO_ERRORS_SCHEMA],
      },
    });
  });

  describe('Planner keyboard shortcuts', () => {
    const shortcutEvent = (key: string): CustomEvent<{ keyboardEvent: KeyboardEvent }> =>
      new CustomEvent('planner-task-shortcut', {
        cancelable: true,
        detail: {
          keyboardEvent: new KeyboardEvent('keydown', {
            key,
            code: key.startsWith('F') ? key : `Key${key}`,
          }),
        },
      });

    const moveDayEvent = (
      component: PlannerTaskComponent,
      key: 'ArrowLeft' | 'ArrowRight',
      target?: HTMLElement,
    ): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', {
        key,
        code: key,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      });
      const host = (
        component as unknown as { _elementRef: { nativeElement: HTMLElement } }
      )._elementRef.nativeElement;
      Object.defineProperty(event, 'target', { value: target ?? host });
      return event;
    };

    for (const [key, expectedDay] of [
      ['ArrowLeft', '2025-12-31'],
      ['ArrowRight', '2026-01-02'],
    ] as const) {
      it(`moves an all-day Planner card one day with ${key}`, () => {
        const task = makeTask();
        const { component } = create(task, true, '2026-01-01');
        const event = moveDayEvent(component, key);

        component.onKeydown(event);

        expect(storeMock.dispatch).toHaveBeenCalledWith(
          PlannerActions.planTaskForDay({
            task,
            day: expectedDay,
            isShowSnack: true,
            isIndirectDateChange: true,
          }),
        );
        expect(event.defaultPrevented).toBeTrue();
      });
    }

    it('uses an overdue timed task date and preserves its local time and reminder', () => {
      const dueWithTime = new Date(2025, 11, 31, 23, 15).getTime();
      const thirtyMinutes = 30 * 60 * 1000;
      const task = makeTask({
        dueWithTime,
        reminderId: 'reminder',
        remindAt: dueWithTime - thirtyMinutes,
      });
      const { component } = create(task, true, '');

      component.onKeydown(moveDayEvent(component, 'ArrowRight'));

      expect(taskSchedulingMock.scheduleTask).toHaveBeenCalledWith(
        task,
        new Date(2026, 0, 1, 23, 15).getTime(),
        'm30',
        false,
        true,
      );
    });

    for (const [key, expectedDate] of [
      ['ArrowLeft', new Date(2026, 8, 13, 1, 0).getTime()],
      ['ArrowRight', new Date(2026, 8, 15, 1, 0).getTime()],
    ] as const) {
      it(`moves a timed task from its scheduled date with ${key} when its displayed logical day differs`, () => {
        // 01:00 on Sep 14 is the late night of Sep 13 with a 04:00 day start (#12012)
        startOfNextDayDiffMs = 4 * 60 * 60 * 1000;
        const dueWithTime = new Date(2026, 8, 14, 1, 0).getTime();
        const task = makeTask({ dueWithTime, remindAt: undefined });
        const { component } = create(task, true, '2026-09-13');

        component.onKeydown(moveDayEvent(component, key));

        expect(taskSchedulingMock.scheduleTask).toHaveBeenCalledWith(
          task,
          expectedDate,
          TaskReminderOptionId.DoNotRemind,
          false,
          true,
        );
      });
    }

    // On the spring-forward Sunday a time just after the day start is less
    // than the offset past midnight, yet it belongs to that Sunday
    it('moves a time just after the day start from its own day on a spring-forward day', () => {
      const gap = findSpringForwardSunday(2026);
      if (!gap) {
        // Timezone without a spring-forward transition (UTC, Tokyo).
        return;
      }
      const dayStartHour = gap.missingHour + 2;
      startOfNextDayDiffMs = dayStartHour * 60 * 60 * 1000;
      const due = new Date(gap.sunday);
      due.setHours(dayStartHour, 30, 0, 0);
      const expected = new Date(due);
      expected.setDate(expected.getDate() + 1);
      const task = makeTask({ dueWithTime: due.getTime(), remindAt: undefined });
      const { component } = create(task, true, getDbDateStr(gap.sunday));

      component.onKeydown(moveDayEvent(component, 'ArrowRight'));

      expect(taskSchedulingMock.scheduleTask).toHaveBeenCalledWith(
        task,
        expected.getTime(),
        TaskReminderOptionId.DoNotRemind,
        false,
        true,
      );
    });

    it('leaves the move-day shortcut untouched in an input and for opt-out cards', () => {
      const optedIn = create(makeTask(), true, '2026-01-01').component;
      const input = document.createElement('input');
      const inputEvent = moveDayEvent(optedIn, 'ArrowRight', input);
      optedIn.onKeydown(inputEvent);

      const optedOut = create(makeTask(), false, '2026-01-01').component;
      const optOutEvent = moveDayEvent(optedOut, 'ArrowRight');
      optedOut.onKeydown(optOutEvent);

      expect(storeMock.dispatch).not.toHaveBeenCalled();
      expect(inputEvent.defaultPrevented).toBeFalse();
      expect(optOutEvent.defaultPrevented).toBeFalse();
    });

    it('lets a configured shortcut override the move-day combination', () => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: {
          ...DEFAULT_GLOBAL_CONFIG.keyboard,
          taskToggleDone: 'Ctrl+Shift+ArrowRight',
        },
      };
      const { component } = create(makeTask(), true, '2026-01-01');
      const event = moveDayEvent(component, 'ArrowRight');

      component.onKeydown(event);

      expect(storeMock.dispatch).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBeFalse();
    });

    it('plans a task for today unless it is done or due today, which would only cost its reminder', () => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskScheduleToday: 'T' },
      };
      const at3pm = (day: number): number => new Date(2026, 8, day, 15).getTime();

      for (const [changes, isPlanned] of [
        [{}, true],
        [{ dueDay: '2026-09-11' }, true],
        [{ dueWithTime: at3pm(11) }, true],
        [{ dueDay: '2026-09-12' }, false],
        [{ dueWithTime: at3pm(12), remindAt: at3pm(12) }, false],
        [{ isDone: true }, false],
      ] as const) {
        taskServiceMock.scheduleForTodayById.calls.reset();
        const { component } = create(makeTask(changes));

        component.onTaskShortcut(shortcutEvent('t'));

        expect(taskServiceMock.scheduleForTodayById.calls.allArgs())
          .withContext(JSON.stringify(changes))
          .toEqual(isPlanned ? [['t1']] : []);
      }
    });

    it('plans an all-day task for tomorrow with the existing Planner action', () => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskScheduleTomorrow: 'M' },
      };
      const { component } = create(makeTask());

      component.onTaskShortcut(shortcutEvent('m'));

      expect(storeMock.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task: makeTask(),
          day: '2026-09-13',
          isShowSnack: true,
        }),
      );
    });

    it('uses the locale first weekday when planning for next week', () => {
      logicalToday = new Date(2026, 8, 13); // Sunday
      firstDayOfWeek = 1; // Monday
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskScheduleNextWeek: 'W' },
      };
      const task = makeTask();
      const { component } = create(task);

      component.onTaskShortcut(shortcutEvent('w'));

      expect(storeMock.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task,
          day: '2026-09-14',
          isShowSnack: true,
        }),
      );
    });

    it('plans next month for the first day across a year boundary', () => {
      logicalToday = new Date(2026, 11, 31);
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskScheduleNextMonth: 'M' },
      };
      const task = makeTask();
      const { component } = create(task);

      component.onTaskShortcut(shortcutEvent('m'));

      expect(storeMock.dispatch).toHaveBeenCalledWith(
        PlannerActions.planTaskForDay({
          task,
          day: '2027-01-01',
          isShowSnack: true,
        }),
      );
    });

    it('preserves a timed task time and reminder offset when moving it', () => {
      const dueWithTime = new Date(2026, 8, 12, 14, 45).getTime();
      const thirtyMinutes = 30 * 60 * 1000;
      const task = makeTask({
        dueWithTime,
        reminderId: 'reminder',
        remindAt: dueWithTime - thirtyMinutes,
      });
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskScheduleTomorrow: 'M' },
      };
      const { component } = create(task);

      component.onTaskShortcut(shortcutEvent('m'));

      expect(taskSchedulingMock.scheduleTask).toHaveBeenCalledWith(
        task,
        new Date(2026, 8, 13, 14, 45).getTime(),
        'm30',
        false,
        false,
      );
    });

    it('preserves a modern timed task reminder without a legacy reminder id', () => {
      const dueWithTime = new Date(2026, 8, 12, 14, 45).getTime();
      const thirtyMinutes = 30 * 60 * 1000;
      const task = makeTask({
        dueWithTime,
        reminderId: null,
        remindAt: dueWithTime - thirtyMinutes,
      });
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskScheduleTomorrow: 'M' },
      };
      const { component } = create(task);

      component.onTaskShortcut(shortcutEvent('m'));

      expect(taskSchedulingMock.scheduleTask).toHaveBeenCalledWith(
        task,
        new Date(2026, 8, 13, 14, 45).getTime(),
        TaskReminderOptionId.m30,
        false,
        false,
      );
    });

    it('keeps reminders disabled when moving a modern timed task', () => {
      const dueWithTime = new Date(2026, 8, 12, 14, 45).getTime();
      const task = makeTask({ dueWithTime, reminderId: null, remindAt: undefined });
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskScheduleTomorrow: 'M' },
      };
      const { component } = create(task);

      component.onTaskShortcut(shortcutEvent('m'));

      expect(taskSchedulingMock.scheduleTask).toHaveBeenCalledWith(
        task,
        new Date(2026, 8, 13, 14, 45).getTime(),
        TaskReminderOptionId.DoNotRemind,
        false,
        false,
      );
    });

    it('moves focus after delayed completion removes the focused card', fakeAsync(() => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskToggleDone: 'D' },
      };
      const scope = document.createElement('planner-day-overdue');
      scope.setAttribute('data-planner-selection-scope', '2026-09-12');
      document.body.appendChild(scope);
      const { fixture, component } = create(makeTask(), true);
      const host = fixture.nativeElement as HTMLElement;
      const next = document.createElement('planner-task');
      next.setAttribute('data-task-id', 'next');
      next.setAttribute('data-task-selectable', 'true');
      scope.append(host, next);
      multiSelectMock.findLiveRowEl.and.callFake((id: string) =>
        id === 'next' ? next : null,
      );
      spyOn(next, 'focus');
      host.focus();
      taskServiceMock.toggleDoneWithAnimation.and.callFake(() =>
        window.setTimeout(() => {
          component.ngOnDestroy();
          host.remove();
        }, 200),
      );

      component.onTaskShortcut(shortcutEvent('d'));
      tick(200);
      tick();

      expect(next.focus).toHaveBeenCalled();
      scope.remove();
    }));

    for (const action of ['delete', 'unschedule', 'complete'] as const) {
      it(`focuses the next available add button after ${action} removes the last overdue card`, fakeAsync(() => {
        config = {
          ...DEFAULT_GLOBAL_CONFIG,
          tasks: { ...DEFAULT_GLOBAL_CONFIG.tasks, isConfirmBeforeDelete: false },
          keyboard: {
            ...DEFAULT_GLOBAL_CONFIG.keyboard,
            taskDelete: 'D',
            taskUnschedule: 'U',
            taskToggleDone: 'C',
          },
        };
        const task = makeTask({ dueDay: '2026-09-11' });
        TestBed.overrideProvider(TaskService, {
          useValue: {
            ...taskServiceMock,
            getByIdWithSubTaskData$: () => of({ ...task, subTasks: [] }),
          },
        });
        const root = document.createElement('div');
        root.innerHTML = `
          <planner-day data-planner-selection-scope="earlier">
            <add-task-inline><button data-add-task-btn>Earlier</button></add-task-inline>
          </planner-day>
          <planner-day-overdue>
            <div data-planner-selection-scope="overdue"></div>
          </planner-day-overdue>
          <planner-day data-planner-selection-scope="open-form">
            <add-task-inline><add-task-bar><button>Form control</button></add-task-bar></add-task-inline>
          </planner-day>
          <planner-day data-planner-selection-scope="next">
            <add-task-inline><button data-add-task-btn>Next</button></add-task-inline>
          </planner-day>`;
        document.body.appendChild(root);
        try {
          const { fixture, component } = create(task, true);
          const host = fixture.nativeElement as HTMLElement;
          const overdue = root.querySelector('planner-day-overdue')!;
          overdue.querySelector('[data-planner-selection-scope]')!.appendChild(host);
          const nextAdd = root.querySelector<HTMLButtonElement>(
            '[data-planner-selection-scope="next"] button',
          )!;
          const removeCard = (): void => {
            component.ngOnDestroy();
            overdue.remove();
          };
          taskServiceMock['remove'].and.callFake(removeCard);
          taskServiceMock.toggleDoneWithAnimation.and.callFake(() =>
            window.setTimeout(removeCard, 200),
          );
          host.focus();

          component.onTaskShortcut(
            shortcutEvent({ delete: 'd', unschedule: 'u', complete: 'c' }[action]),
          );
          if (action === 'unschedule') {
            expect(storeMock.dispatch).toHaveBeenCalled();
            removeCard();
          }
          tick(200);

          expect(overdue.isConnected).toBeFalse();
          expect(document.activeElement).toBe(nextAdd);
        } finally {
          root.remove();
        }
      }));
    }

    it('moves focus while the destroyed card remains connected for its leave animation', fakeAsync(() => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskToggleDone: 'D' },
      };
      const scope = document.createElement('planner-day-overdue');
      scope.setAttribute('data-planner-selection-scope', '2026-09-12');
      document.body.appendChild(scope);
      const { fixture, component } = create(makeTask(), true);
      const host = fixture.nativeElement as HTMLElement;
      const next = document.createElement('planner-task');
      next.setAttribute('data-task-id', 'next');
      next.setAttribute('data-task-selectable', 'true');
      scope.append(host, next);
      multiSelectMock.findLiveRowEl.and.callFake((id: string) =>
        id === 'next' ? next : null,
      );
      spyOn(next, 'focus');
      host.focus();

      component.onTaskShortcut(shortcutEvent('d'));
      component.ngOnDestroy();
      tick();

      expect(host.isConnected).toBeTrue();
      expect(next.focus).toHaveBeenCalled();
      scope.remove();
    }));

    it('does not steal focus after delayed completion when the user moved it', fakeAsync(() => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskToggleDone: 'D' },
      };
      const scope = document.createElement('planner-day-overdue');
      scope.setAttribute('data-planner-selection-scope', '2026-09-12');
      document.body.appendChild(scope);
      const { fixture, component } = create(makeTask(), true);
      const host = fixture.nativeElement as HTMLElement;
      const next = document.createElement('planner-task');
      next.setAttribute('data-task-id', 'next');
      next.setAttribute('data-task-selectable', 'true');
      const userTarget = document.createElement('button');
      scope.append(host, next, userTarget);
      multiSelectMock.findLiveRowEl.and.returnValue(next);
      spyOn(next, 'focus');
      host.focus();
      taskServiceMock.toggleDoneWithAnimation.and.callFake(() =>
        window.setTimeout(() => {
          component.ngOnDestroy();
          host.remove();
        }, 200),
      );

      component.onTaskShortcut(shortcutEvent('d'));
      userTarget.focus();
      tick(200);
      tick();

      expect(next.focus).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(userTarget);
      scope.remove();
    }));

    it('uses the move fallback when an overdue completion is still pending', fakeAsync(() => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskToggleDone: 'D' },
      };
      const scope = document.createElement('planner-day-overdue');
      scope.setAttribute('data-planner-selection-scope', 'overdue');
      document.body.appendChild(scope);
      const task = makeTask({ dueWithTime: new Date(2026, 8, 11, 14, 45).getTime() });
      const { fixture, component } = create(task, true, '2026-09-11');
      const host = fixture.nativeElement as HTMLElement;
      const next = document.createElement('planner-task');
      next.setAttribute('data-task-id', 'next');
      next.setAttribute('data-task-selectable', 'true');
      const moved = document.createElement('planner-task');
      scope.append(host, next, moved);
      multiSelectMock.findLiveRowEl.and.callFake((id: string) =>
        id === task.id ? moved : id === 'next' ? next : null,
      );
      spyOn(next, 'focus');
      spyOn(moved, 'focus');
      host.focus();
      taskSchedulingMock.scheduleTask.and.callFake(() => {
        component.ngOnDestroy();
        host.remove();
      });

      component.onTaskShortcut(shortcutEvent('d'));
      component.onKeydown(moveDayEvent(component, 'ArrowRight'));
      tick();

      expect(moved.focus).toHaveBeenCalled();
      expect(next.focus).not.toHaveBeenCalled();
      scope.remove();
    }));

    it('restores focus when a moved task stays overdue until completion', fakeAsync(() => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskToggleDone: 'D' },
      };
      const scope = document.createElement('planner-day-overdue');
      scope.setAttribute('data-planner-selection-scope', 'overdue');
      document.body.appendChild(scope);
      const task = makeTask({ dueWithTime: new Date(2026, 8, 9, 14, 45).getTime() });
      const { fixture, component } = create(task, true, '2026-09-09');
      const host = fixture.nativeElement as HTMLElement;
      const next = document.createElement('planner-task');
      next.setAttribute('data-task-id', 'next');
      next.setAttribute('data-task-selectable', 'true');
      scope.append(host, next);
      multiSelectMock.findLiveRowEl.and.callFake((id: string) =>
        id === 'next' ? next : null,
      );
      spyOn(next, 'focus');
      host.focus();
      taskServiceMock.toggleDoneWithAnimation.and.callFake(() =>
        window.setTimeout(() => {
          component.ngOnDestroy();
          host.remove();
        }, 200),
      );

      component.onTaskShortcut(shortcutEvent('d'));
      component.onKeydown(moveDayEvent(component, 'ArrowRight'));
      tick(200);
      tick();

      expect(next.focus).toHaveBeenCalled();
      scope.remove();
    }));

    it('does not consume time tracking when the feature is disabled', () => {
      TestBed.overrideProvider(GlobalConfigService, {
        useValue: {
          cfg: () => ({
            ...DEFAULT_GLOBAL_CONFIG,
            keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, togglePlay: 'Y' },
          }),
          appFeatures: () => ({ isTimeTrackingEnabled: false }),
        },
      });
      const { component } = create(makeTask());
      const event = shortcutEvent('y');

      component.onTaskShortcut(event);

      expect(event.defaultPrevented).toBeFalse();
    });

    it('routes the native context-menu key to the Planner card menu', () => {
      const { component } = create(makeTask());
      spyOn(component, 'openContextMenu');
      const event = new CustomEvent<{ keyboardEvent: KeyboardEvent }>(
        'planner-task-shortcut',
        {
          cancelable: true,
          detail: {
            keyboardEvent: new KeyboardEvent('keydown', {
              key: 'ContextMenu',
              code: 'ContextMenu',
            }),
          },
        },
      );

      component.onTaskShortcut(event);

      expect(event.defaultPrevented).toBeTrue();
    });

    it('focuses the local add button when a schedule dialog moves the last card', fakeAsync(() => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        keyboard: { ...DEFAULT_GLOBAL_CONFIG.keyboard, taskSchedule: 'S' },
      };
      const closed = new Subject<void>();
      matDialogMock.open.and.returnValue({ afterClosed: () => closed } as never);
      const scope = document.createElement('planner-day');
      scope.setAttribute('data-planner-selection-scope', '2026-09-12');
      const add = document.createElement('button');
      // Mirrors the real template: focus recovery targets the marked collapsed
      // button, never a button inside the open add-task-bar.
      add.setAttribute('data-add-task-btn', '');
      const addTask = document.createElement('add-task-inline');
      addTask.appendChild(add);
      scope.appendChild(addTask);
      document.body.appendChild(scope);
      const { fixture, component } = create(makeTask(), true);
      scope.appendChild(fixture.nativeElement);
      spyOn(add, 'focus');
      fixture.nativeElement.focus();
      expect(document.activeElement).toBe(fixture.nativeElement);

      component.onTaskShortcut(shortcutEvent('s'));
      fixture.nativeElement.remove();
      closed.next();
      tick();

      expect(add.focus).toHaveBeenCalled();
      scope.remove();
    }));

    // #8583: Enter in the delete confirm deletes the task.
    it('focuses the confirm button of the delete dialog', () => {
      config = {
        ...DEFAULT_GLOBAL_CONFIG,
        tasks: { ...DEFAULT_GLOBAL_CONFIG.tasks, isConfirmBeforeDelete: true },
        keyboard: {
          ...DEFAULT_GLOBAL_CONFIG.keyboard,
          taskDelete: 'D',
          taskToggleDone: 'C',
        },
      };
      matDialogMock.open.and.returnValue({ afterClosed: () => new Subject() } as never);
      const { component } = create(makeTask(), true);

      component.onTaskShortcut(shortcutEvent('d'));

      expect(matDialogMock.open).toHaveBeenCalledWith(
        jasmine.anything(),
        jasmine.objectContaining({
          data: jasmine.objectContaining({ isFocusConfirm: true }),
        }),
      );
    });

    describe('moving the focus between days', () => {
      let planView: HTMLElement;
      let cards: ComponentRef<PlannerTaskComponent>[];
      // Two cards overdue, none today, two tomorrow.
      const days: Record<string, string[]> = {
        overdue: ['o1', 'o2'],
        today: [],
        tomorrow: ['t1', 't2'],
      };

      beforeEach(() => {
        cards = [];
        planView = document.createElement('planner-plan-view');
        for (const [day, ids] of Object.entries(days)) {
          const scope = document.createElement('div');
          scope.setAttribute('data-planner-selection-scope', day);
          for (const id of ids) {
            // TestBed hosts a component in a div, the navigation looks for the tag.
            const hostElement = scope.appendChild(document.createElement('planner-task'));
            const card = createComponent(PlannerTaskComponent, {
              environmentInjector: TestBed.inject(EnvironmentInjector),
              hostElement,
            });
            card.setInput('task', makeTask({ id }));
            card.setInput('focusable', true);
            card.changeDetectorRef.detectChanges();
            cards.push(card);
          }
          planView.appendChild(scope);
        }
        document.body.appendChild(planView);
      });

      afterEach(() => {
        cards.forEach((card) => card.destroy());
        planView.remove();
      });

      const focusedAfter = (from: string, key: string): string | null | undefined => {
        const card = planView.querySelector<HTMLElement>(`[data-task-id="${from}"]`);
        card?.focus();
        card?.dispatchEvent(
          new KeyboardEvent('keydown', { key, code: key, bubbles: true }),
        );
        return document.activeElement?.getAttribute('data-task-id');
      };

      const cases: [from: string, key: string, inColumns: string, inVertical: string][] =
        [
          ['o1', 'ArrowDown', 'o2', 'o2'],
          ['o2', 'ArrowDown', 'o2', 't1'],
          ['t1', 'ArrowUp', 't1', 'o2'],
          ['o1', 'ArrowUp', 'o1', 'o1'],
          ['t2', 'ArrowDown', 't2', 't2'],
          ['o2', 'ArrowRight', 't2', 't1'],
          ['t2', 'ArrowLeft', 'o2', 'o1'],
          ['o2', 'ArrowLeft', 'o2', 'o2'],
        ];
      for (const [from, key, inColumns, inVertical] of cases) {
        it(`takes ${key} on ${from} to ${inColumns} in columns and ${inVertical} in the vertical layout`, () => {
          expect(focusedAfter(from, key)).toBe(inColumns);

          planView.classList.add('isVertical');

          expect(focusedAfter(from, key)).toBe(inVertical);
        });
      }
    });

    describe('reordering all-day cards', () => {
      const TODAY = '2026-09-12';
      const TOMORROW = '2026-09-13';
      let scope: HTMLElement;

      beforeEach(() => {
        scope = document.createElement('planner-day');
        scope.setAttribute('data-planner-selection-scope', TODAY);
        scope.innerHTML = '<div class="normal-tasks"></div>';
        document.body.appendChild(scope);
      });
      afterEach(() => scope.remove());

      /** Presses the shortcut on the card `t1` among the cards of a day. */
      const reorder = (
        day: string,
        ids: readonly string[],
        direction: 'up' | 'down' | 'top' | 'bottom',
      ): void => {
        const { component } = create(makeTask(), true, day);
        for (const id of ids) {
          const row = document.createElement('planner-task');
          row.setAttribute('data-task-id', id);
          row.setAttribute('data-task-selectable', 'true');
          scope.firstElementChild!.appendChild(row);
          if (id === 't1') {
            (
              component as unknown as { _elementRef: { nativeElement: HTMLElement } }
            )._elementRef.nativeElement = row;
          }
        }
        (
          component as unknown as { _reorderAllDay: (d: typeof direction) => void }
        )._reorderAllDay(direction);
      };

      for (const [name, expectedAction] of [
        ['up', moveTaskUpInTodayList],
        ['down', moveTaskDownInTodayList],
        ['top', moveTaskToTopInTodayList],
        ['bottom', moveTaskToBottomInTodayList],
      ] as const) {
        it(`uses Today ordering semantics for a move ${name}`, () => {
          reorder(TODAY, ['first', 't1', 'last'], name);

          expect(storeMock.dispatch).toHaveBeenCalledWith(
            expectedAction({
              taskId: 't1',
              workContextType: WorkContextType.TAG,
              workContextId: TODAY_TAG.id,
              doneTaskIds: ['first', 't1', 'last'],
            }),
          );
        });
      }

      // The stored list also has tasks that the day doesn't show.
      for (const [name, expected] of [
        ['up', 'at1bc'],
        ['down', 'abct1'],
        ['top', 't1abc'],
        ['bottom', 'abct1'],
      ] as const) {
        it(`moves a card of another day ${name} among the shown ones`, () => {
          const storedIds = ['hidden1', 'a', 'hidden2', 'b', 't1', 'hidden3', 'c'];
          const state = { ...plannerInitialState, days: { [TOMORROW]: storedIds } };
          storeMock.selectSignal.and.returnValue(signal(state));

          reorder(TOMORROW, ['a', 'b', 't1', 'c'], name);

          const action = storeMock.dispatch.calls.mostRecent().args[0] as unknown;
          const ids = plannerReducer(state, action as Action).days[TOMORROW];
          expect(ids.filter((id) => !id.startsWith('hidden')).join('')).toBe(expected);
        });
      }
    });
  });

  describe('touch selection', () => {
    it('selects planner cards by tapping their title or host without opening details', () => {
      const { fixture, component } = create(makeTask(), true);
      multiSelectMock.isTouchSelectionMode.set(true);
      fixture.detectChanges();

      expect(component.isTouchSelecting()).toBeTrue();
      expect(fixture.nativeElement.querySelector('done-toggle')).toBeNull();
      expect(fixture.nativeElement.querySelector('swipe-block').canSwipe).toBeFalse();

      for (const target of [
        fixture.nativeElement.querySelector('.title'),
        fixture.nativeElement,
      ]) {
        multiSelectMock.toggle.calls.reset();
        target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        expect(multiSelectMock.toggle).toHaveBeenCalledOnceWith('t1');
      }
      fixture.nativeElement.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      expect(TestBed.inject(TaskService).setSelectedId).not.toHaveBeenCalled();
      expect(taskServiceMock.toggleDoneWithAnimation).not.toHaveBeenCalled();

      multiSelectMock.isTouchSelectionMode.set(false);
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('done-toggle')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('swipe-block').canSwipe).toBeTrue();
    });

    it('does not open details when tapping the host deselects the last task', () => {
      multiSelectMock.isTouchSelectionMode.set(true);
      multiSelectMock.toggle.and.callFake(() =>
        multiSelectMock.isTouchSelectionMode.set(false),
      );
      const { fixture } = create(makeTask(), true);
      fixture.nativeElement.click();
      expect(multiSelectMock.toggle).toHaveBeenCalledOnceWith('t1');
      expect(TestBed.inject(TaskService).setSelectedId).not.toHaveBeenCalled();
    });

    it('keeps opted-out cards outside touch selection mode', () => {
      multiSelectMock.isTouchSelectionMode.set(true);
      const { fixture, component } = create(makeTask());
      expect(component.isTouchSelecting()).toBeFalse();
      expect(fixture.nativeElement.querySelector('done-toggle')).not.toBeNull();
      fixture.nativeElement.querySelector('.title').click();
      expect(multiSelectMock.toggle).not.toHaveBeenCalled();
      expect(TestBed.inject(TaskService).setSelectedId).toHaveBeenCalledWith('t1');
    });
  });

  it('intercepts a modifier click before an embedded control activates', () => {
    const { fixture } = create(makeTask(), true);
    const embedded = fixture.nativeElement.querySelector('done-toggle') as HTMLElement;
    embedded.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }),
    );

    expect(multiSelectMock.toggle).toHaveBeenCalledWith('t1');
    expect(taskServiceMock.toggleDoneWithAnimation).not.toHaveBeenCalled();
  });

  it('lets a modifier click on a link open it instead of selecting the card', () => {
    const { fixture } = create(makeTask(), true);
    const link = document.createElement('a');
    link.href = 'https://example.com';
    fixture.nativeElement.appendChild(link);
    const event = new MouseEvent('click', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
    });

    // Registered before the blocker below, so it sees exactly what the
    // component's capture-phase handler did and nothing else.
    let wasPreventedByComponent: boolean | null = null;
    link.addEventListener('click', () => {
      wasPreventedByComponent = event.defaultPrevented;
    });
    // A real Ctrl+click on a real href would have the browser act on the
    // navigation and take the whole Karma run with it, so block the default
    // once the assertion above has its answer.
    const blockNavigation = (e: Event): void => e.preventDefault();
    window.addEventListener('click', blockNavigation);
    try {
      link.dispatchEvent(event);
    } finally {
      window.removeEventListener('click', blockNavigation);
    }

    // null would mean the click never even reached the link: the selection
    // handler runs in the capture phase, so without its link bail-out it
    // preventDefault's and stopPropagation's the Ctrl+click there, and the
    // browser never opens the new tab.
    expect(wasPreventedByComponent).toBeFalse();
    expect(multiSelectMock.toggle).not.toHaveBeenCalled();
  });

  it('preserves Shift selection inside an embedded input', () => {
    const { fixture } = create(makeTask(), true);
    const input = document.createElement('input');
    fixture.nativeElement.appendChild(input);
    const event = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      shiftKey: true,
    });

    input.dispatchEvent(event);

    expect(event.defaultPrevented).toBeFalse();
  });

  it('focuses and opens details for an opted-in Planner card on a plain click', () => {
    const { component } = create(makeTask(), true);
    const host = (component as unknown as { _elementRef: { nativeElement: HTMLElement } })
      ._elementRef.nativeElement;
    spyOn(host, 'focus');
    const title = host.querySelector('.title') as HTMLElement;

    title.click();

    expect(host.focus).toHaveBeenCalled();
    expect(taskServiceMock['setSelectedId']).toHaveBeenCalledOnceWith('t1');
  });

  it('opens details for an opted-in Planner card on double click', () => {
    const { fixture } = create(makeTask(), true);
    const title = fixture.nativeElement.querySelector('.title') as HTMLElement;

    title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(taskServiceMock['setSelectedId']).toHaveBeenCalledOnceWith('t1');
  });

  it('does not open details for a modifier double click', () => {
    const { fixture } = create(makeTask(), true);
    const title = fixture.nativeElement.querySelector('.title') as HTMLElement;

    title.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, ctrlKey: true }));

    expect(taskServiceMock['setSelectedId']).not.toHaveBeenCalled();
  });

  it('keeps single-click detail opening for non-Planner consumers', () => {
    const { fixture } = create(makeTask());
    const title = fixture.nativeElement.querySelector('.title') as HTMLElement;

    title.click();

    expect(taskServiceMock['setSelectedId']).toHaveBeenCalledOnceWith('t1');
  });

  it('does not move focus to the card when an embedded input is clicked', () => {
    const { component } = create(makeTask(), true);
    const host = (component as unknown as { _elementRef: { nativeElement: HTMLElement } })
      ._elementRef.nativeElement;
    const input = document.createElement('input');
    host.appendChild(input);
    spyOn(host, 'focus');

    input.click();

    expect(host.focus).not.toHaveBeenCalled();
  });

  it('renders the template without throwing', () => {
    expect(() => create(makeTask({ title: 'plain title' }))).not.toThrow();
  });

  describe('titleHasLinks', () => {
    it('is false for a plain title', () => {
      const { component } = create(makeTask({ title: 'plain title' }));
      expect(component.titleHasLinks()).toBe(false);
    });

    it('is true for a title containing a URL', () => {
      const { component } = create(makeTask({ title: 'see https://example.com' }));
      expect(component.titleHasLinks()).toBe(true);
    });
  });

  describe('timeEstimate', () => {
    it('does not overwrite an externally updated estimate when the same duration is pasted inline', fakeAsync(() => {
      const hour = 60 * 60 * 1000;
      const task = makeTask({ timeEstimate: 0, timeSpent: 0 });
      const { fixture, component } = create(task);
      tick();
      const input = fixture.nativeElement.querySelector(
        'inline-input input',
      ) as HTMLInputElement;
      const update = taskServiceMock['update'] as jasmine.Spy;

      input.focus();
      input.value = '1h';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.blur();
      expect(update).toHaveBeenCalledOnceWith(task.id, { timeEstimate: hour });
      fixture.componentRef.setInput('task', { ...task, timeEstimate: hour });
      fixture.detectChanges();
      tick();

      // The estimation dialog can update this task while Planner retains its row.
      fixture.componentRef.setInput('task', { ...task, timeEstimate: 2 * hour });
      fixture.detectChanges();
      tick();
      expect(fixture.nativeElement.querySelector('inline-input input')).toBe(input);
      expect(input.value).toBe('2h');
      update.calls.reset();

      input.focus();
      input.value = '2h';
      input.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertFromPaste',
          data: '2h',
        }),
      );
      input.blur();

      expect(update.calls.allArgs()).toEqual([]);
      expect(component.timeEstimate()).toBe(2 * hour);
      expect(input.value).toBe('2h');
    }));

    it('does not save an inline estimate typed before an external update replaced it', fakeAsync(() => {
      const hour = 60 * 60 * 1000;
      const task = makeTask({ timeEstimate: 0, timeSpent: 0 });
      const { fixture, component } = create(task);
      tick();
      const input = fixture.nativeElement.querySelector(
        'inline-input input',
      ) as HTMLInputElement;
      const update = taskServiceMock['update'] as jasmine.Spy;

      input.focus();
      input.value = '1h';
      input.dispatchEvent(new Event('input', { bubbles: true }));

      // A sync op or another window updates the estimate while the field is focused.
      fixture.componentRef.setInput('task', { ...task, timeEstimate: 2 * hour });
      fixture.detectChanges();
      tick();
      expect(fixture.nativeElement.querySelector('inline-input input')).toBe(input);
      expect(input.value).toBe('2h');

      input.value = '2h';
      input.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          inputType: 'insertFromPaste',
          data: '2h',
        }),
      );
      input.blur();

      expect(update.calls.allArgs()).toEqual([]);
      expect(component.timeEstimate()).toBe(2 * hour);
      expect(input.value).toBe('2h');
    }));

    it('returns the raw estimate when the task has subTaskIds', () => {
      const { component } = create(
        makeTask({ timeEstimate: 5000, timeSpent: 2000, subTaskIds: ['s1'] }),
      );
      expect(component.timeEstimate()).toBe(5000);
    });
  });

  describe('isCurrent', () => {
    it('is true when the current task id equals the task id and reflects on the host', () => {
      currentTaskId.set('t1');
      const { fixture, component } = create(makeTask({ id: 't1' }));
      expect(component.isCurrent()).toBe(true);
      expect(fixture.debugElement.nativeElement.classList.contains('isCurrent')).toBe(
        true,
      );
    });

    it('flips to false when the current task id changes', () => {
      currentTaskId.set('t1');
      const { fixture, component } = create(makeTask({ id: 't1' }));
      expect(component.isCurrent()).toBe(true);

      currentTaskId.set('other');
      fixture.detectChanges();
      expect(component.isCurrent()).toBe(false);
      expect(fixture.debugElement.nativeElement.classList.contains('isCurrent')).toBe(
        false,
      );
    });
  });

  describe('isDone host class', () => {
    it('carries the isDone class when the task is done', () => {
      const { fixture } = create(makeTask({ isDone: true }));
      expect(fixture.debugElement.nativeElement.classList.contains('isDone')).toBe(true);
    });

    it('omits the isDone class when the task is not done', () => {
      const { fixture } = create(makeTask({ isDone: false }));
      expect(fixture.debugElement.nativeElement.classList.contains('isDone')).toBe(false);
    });
  });

  describe('priority indicator', () => {
    it('renders the shared indicator only when the task has a priority', () => {
      const withPriority = create(makeTask({ priority: 3 }));
      expect(
        withPriority.fixture.nativeElement.querySelector('task-priority-indicator'),
      ).toBeTruthy();

      const withoutPriority = create(makeTask());
      expect(
        withoutPriority.fixture.nativeElement.querySelector('task-priority-indicator'),
      ).toBeNull();
    });
  });

  describe('done toggle (#9929 fallout)', () => {
    /**
     * The Planner has no multi-select, so its `done-toggle` must NOT opt into
     * the multi-select bail — a Ctrl/Cmd/Shift click here has to keep marking
     * the task done. Adding `[isMultiSelectAware]="true"` to this template (as
     * `task.component.html` correctly does) would swallow the toggle AND let
     * the click bubble to the planner row, which opens the detail panel.
     */
    const clickToggle = (task: TaskCopy, init: MouseEventInit): void => {
      const { fixture } = create(task);
      const toggle = fixture.nativeElement.querySelector('done-toggle') as HTMLElement;
      toggle.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true, ...init }),
      );
    };

    it('marks the task done on a plain click', () => {
      clickToggle(makeTask({ isDone: false }), {});
      expect(taskServiceMock.toggleDoneWithAnimation).toHaveBeenCalled();
    });

    for (const [name, init] of [
      ['ctrl', { ctrlKey: true }],
      ['meta', { metaKey: true }],
      ['shift', { shiftKey: true }],
    ] as const) {
      it(`still marks the task done on a ${name}+click`, () => {
        clickToggle(makeTask({ isDone: false }), init);
        expect(taskServiceMock.toggleDoneWithAnimation).toHaveBeenCalled();
      });
    }
  });
});
