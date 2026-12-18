import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, of } from 'rxjs';
import { WorkContextService } from '../../features/work-context/work-context.service';
import { NestedTaskService } from '../../features/tasks/nested-task.service';
import { TaskWithSubTasks } from '../../features/tasks/task.model';
import { TagTaskPageComponent } from './tag-task-page.component';

describe('TagTaskPageComponent', () => {
  const row = (id: string, isDone = false): TaskWithSubTasks =>
    ({ id, parentId: 'R', isDone, subTasks: [] }) as unknown as TaskWithSubTasks;

  const setUp = (
    undone: TaskWithSubTasks[],
    done: TaskWithSubTasks[],
  ): TagTaskPageComponent => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: WorkContextService,
          useValue: {
            backlogTasks$: of([]),
            undoneTasks$: new BehaviorSubject(undone),
            doneTasks$: new BehaviorSubject(done),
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
  });

  it('keeps a nested subtask as its own row when its middle task is not listed', () => {
    const cmp = setUp([row('G')], []);

    expect(cmp.undoneTasks().map((t) => t.id)).toEqual(['G']);
  });
});
