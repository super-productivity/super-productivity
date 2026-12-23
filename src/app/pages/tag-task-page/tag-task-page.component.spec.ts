import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
import { WorkContextService } from '../../features/work-context/work-context.service';
import { NestedTaskService } from '../../features/tasks/nested-task.service';
import { TaskWithSubTasks } from '../../features/tasks/task.model';
import { TagTaskPageComponent } from './tag-task-page.component';
import { provideMockStore } from '@ngrx/store/testing';
import { selectLaterTodayTasksWithSubTasks } from '../../features/tasks/store/task.selectors';

describe('TagTaskPageComponent', () => {
  const row = (id: string, isDone = false): TaskWithSubTasks =>
    ({ id, parentId: 'R', isDone, subTasks: [] }) as unknown as TaskWithSubTasks;

  const setUp = (
    undone: TaskWithSubTasks[],
    done: TaskWithSubTasks[],
    { isTodayList = false, laterToday = [] as TaskWithSubTasks[] } = {},
  ): TagTaskPageComponent => {
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({
          selectors: [{ selector: selectLaterTodayTasksWithSubTasks, value: laterToday }],
        }),
        {
          provide: WorkContextService,
          useValue: {
            backlogTasks$: of([]),
            undoneTasks$: new BehaviorSubject(undone),
            doneTasks$: new BehaviorSubject(done),
            isTodayListSignal: signal(isTodayList),
          },
        },
        {
          provide: NestedTaskService,
          useValue: { targetById: signal({ G: 'M' }) },
        },
      ],
    });
    // Only the class logic is under test; the template pulls in the whole work view.
    TestBed.overrideComponent(TagTaskPageComponent, {
      set: { template: '', imports: [] },
    });
    return TestBed.createComponent(TagTaskPageComponent).componentInstance;
  };

  it('shows a nested subtask only under its middle task in the same list', () => {
    const cmp = setUp([row('M'), row('G'), row('X')], []);

    expect(cmp.undoneTasks().map((t) => t.id)).toEqual(['M', 'X']);
  });

  it('drops a done nested subtask from the done list when its middle task is undone', () => {
    const cmp = setUp([row('M')], [row('G', true), row('D', true)]);

    expect(cmp.undoneTasks().map((t) => t.id)).toEqual(['M']);
    expect(cmp.doneTasks().map((t) => t.id)).toEqual(['D']);
    expect(cmp.hasNestedDoneTasks()).toBeTrue();
  });

  it('keeps an open nested subtask in the open list when its middle task is done', () => {
    const cmp = setUp([row('G'), row('X')], [row('M', true)]);

    expect(cmp.undoneTasks().map((t) => t.id)).toEqual(['G', 'X']);
    expect(cmp.doneTasks().map((t) => t.id)).toEqual(['M']);
    expect(cmp.hasNestedDoneTasks()).toBeFalse();
  });

  it('shows a nested subtask only under its middle task in Later today', () => {
    const cmp = setUp([row('G'), row('X')], [], {
      isTodayList: true,
      laterToday: [row('M')],
    });

    expect(cmp.undoneTasks().map((t) => t.id)).toEqual(['X']);
  });

  it('ignores Later today rows outside the Today list', () => {
    const cmp = setUp([row('G'), row('X')], [], { laterToday: [row('M')] });

    expect(cmp.undoneTasks().map((t) => t.id)).toEqual(['G', 'X']);
  });

  it('keeps a nested subtask as its own row when its middle task is not listed', () => {
    const cmp = setUp([row('G')], []);

    expect(cmp.undoneTasks().map((t) => t.id)).toEqual(['G']);
  });
});
