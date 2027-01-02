import { Component, input, signal } from '@angular/core';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { DateService } from '../../../core/date/date.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { ScheduleExternalDragService } from '../../schedule/schedule-week/schedule-external-drag.service';
import { TaskMultiDragService } from '../../tasks/task-multi-drag.service';
import { TaskMultiSelectService } from '../../tasks/task-multi-select.service';
import { DEFAULT_TASK, TaskCopy } from '../../tasks/task.model';
import { PlannerDeadlineTaskComponent } from '../planner-deadline-task/planner-deadline-task.component';
import { PlannerTaskComponent } from '../planner-task/planner-task.component';
import { PlannerDayOverdueComponent } from './planner-day-overdue.component';

@Component({ selector: 'planner-task', template: '' })
class PlannerTaskStubComponent {
  task = input<TaskCopy>();
  day = input<string>();
  focusable = input<boolean>();
}

@Component({ selector: 'planner-deadline-task', template: '' })
class PlannerDeadlineTaskStubComponent {
  task = input<TaskCopy>();
}

describe('PlannerDayOverdueComponent', () => {
  const TODAY = '2026-05-11';
  const DAY_START_OFFSET = 4 * 60 * 60 * 1000;

  let fixture: ComponentFixture<PlannerDayOverdueComponent>;
  let store: MockStore;
  let findLiveRowEl: jasmine.Spy<(id: string) => HTMLElement | null>;

  const task = (id: string, changes: Partial<TaskCopy> = {}): TaskCopy =>
    ({ ...DEFAULT_TASK, id, title: id, dueDay: '2026-05-10', ...changes }) as TaskCopy;

  const addAllBtn = (): HTMLButtonElement | null =>
    (fixture.nativeElement as HTMLElement).querySelector('.add-all-btn');

  const render = (overdue: TaskCopy[], deadlines: TaskCopy[] = []): void => {
    fixture.componentRef.setInput('overdueTasks', overdue);
    fixture.componentRef.setInput('overdueDeadlineTasks', deadlines);
    fixture.detectChanges();
  };

  beforeEach(() => {
    findLiveRowEl = jasmine.createSpy('findLiveRowEl').and.returnValue(null);

    TestBed.configureTestingModule({
      imports: [PlannerDayOverdueComponent],
      providers: [
        provideTranslateService(),
        provideMockStore(),
        {
          provide: DateService,
          useValue: {
            todayStr: () => TODAY,
            getStartOfNextDayDiffMs: () => DAY_START_OFFSET,
          },
        },
        { provide: LayoutService, useValue: { isXs: signal(false) } },
        { provide: ScheduleExternalDragService, useValue: {} },
        { provide: TaskMultiDragService, useValue: {} },
        {
          provide: TaskMultiSelectService,
          useValue: {
            isTouchSelectionMode: signal(false),
            selectedIds: signal(new Set<string>()),
            count: signal(0),
            findLiveRowEl,
          },
        },
      ],
    }).overrideComponent(PlannerDayOverdueComponent, {
      remove: { imports: [PlannerTaskComponent, PlannerDeadlineTaskComponent] },
      add: { imports: [PlannerTaskStubComponent, PlannerDeadlineTaskStubComponent] },
    });

    fixture = TestBed.createComponent(PlannerDayOverdueComponent);
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  it('plans every overdue task for today with one action and leaves deadlines out', () => {
    render(
      [task('a'), task('parent'), task('sub', { parentId: 'parent' })],
      [task('deadline', { dueDay: undefined, deadlineDay: '2026-05-10' })],
    );

    addAllBtn()!.click();

    // An exact match: a parentTaskMap would leave sub tasks of today's tasks behind.
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.planTasksForToday({
        taskIds: ['a', 'parent', 'sub'],
        today: TODAY,
        startOfNextDayDiffMs: DAY_START_OFFSET,
      }),
    );
  });

  it('offers no button when only deadlines are overdue', () => {
    render([], [task('deadline', { dueDay: undefined, deadlineDay: '2026-05-10' })]);

    expect(addAllBtn()).toBeNull();
  });

  it('moves focus to the first moved card that is shown', fakeAsync(() => {
    const card = document.createElement('button');
    document.body.appendChild(card);
    findLiveRowEl.and.callFake((id) => (id === 'b' ? card : null));
    render([task('a'), task('b'), task('c')]);

    addAllBtn()!.click();
    tick();

    expect(document.activeElement).toBe(card);
    card.remove();
  }));
});
