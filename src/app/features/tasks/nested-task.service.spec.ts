import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { createNestIndexBuilder } from '../../util/nested-task';
import { SnackService } from '../../core/snack/snack.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { T } from '../../t.const';
import { NestedTaskService } from './nested-task.service';
import { selectNestIndex } from './store/nested-task.selectors';
import { moveSubTask } from './store/task.actions';
import { selectTaskEntities } from './store/task.selectors';
import { HideSubTasksMode, Task } from './task.model';
import { TaskService } from './task.service';

const task = (partial: Partial<Task> & { id: string }): Task =>
  ({ subTaskIds: [], ...partial }) as Task;

describe('NestedTaskService', () => {
  let service: NestedTaskService;
  let store: MockStore;
  let taskService: jasmine.SpyObj<TaskService>;
  let snackService: jasmine.SpyObj<SnackService>;

  // stored [M, X, G] shows M > G, X; M is collapsed.
  const entities: Record<string, Task> = {
    R: task({ id: 'R', subTaskIds: ['M', 'X', 'G'] }),
    M: task({ id: 'M', parentId: 'R', _hideSubTasksMode: HideSubTasksMode.HideAll }),
    X: task({ id: 'X', parentId: 'R' }),
    G: task({ id: 'G', parentId: 'R', nestedUnderId: 'M' }),
  };

  beforeEach(() => {
    taskService = jasmine.createSpyObj('TaskService', [
      'moveUp',
      'moveDown',
      'showSubTasks',
    ]);
    snackService = jasmine.createSpyObj('SnackService', ['open']);
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({
          selectors: [
            { selector: selectTaskEntities, value: entities },
            {
              selector: selectNestIndex,
              value: createNestIndexBuilder<Task>()(entities),
            },
          ],
        }),
        { provide: TaskService, useValue: taskService },
        { provide: SnackService, useValue: snackService },
      ],
    });
    service = TestBed.inject(NestedTaskService);
    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
  });

  it('indents under the level-2 row above and expands it', () => {
    expect(service.indent('X')).toBe(true);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id: 'X', changes: { nestedUnderId: 'M' } },
      }),
    );
    expect(taskService.showSubTasks).toHaveBeenCalledOnceWith('M');
  });

  it('refuses an indent with a snack that says why', () => {
    expect(service.indent('M')).toBe(false);
    expect(service.indent('R')).toBe(false);
    expect(store.dispatch).not.toHaveBeenCalled();
    expect(snackService.open.calls.allArgs().map(([cfg]) => cfg)).toEqual([
      jasmine.objectContaining({ msg: T.F.TASK.S.INDENT_DEPTH }),
      jasmine.objectContaining({ msg: T.F.TASK.S.INDENT_TOP_LEVEL }),
    ]);
  });

  it('outdents a nested child and refuses a task that is not nested', () => {
    expect(service.outdent('G')).toBe(true);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.updateTask({
        task: { id: 'G', changes: { nestedUnderId: null } },
      }),
    );
    expect(service.outdent('X')).toBe(false);
    expect(store.dispatch).toHaveBeenCalledTimes(1);
    expect(snackService.open).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({ msg: T.F.TASK.S.OUTDENT_NOT_NESTED }),
    );
  });

  it('reorders among displayed neighbours, anchored in the stored order', () => {
    // level-2 rows [M, X]: X up goes before M.
    expect(service.moveInDisplay('X', true, false)).toBe(true);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      moveSubTask({ taskId: 'X', srcTaskId: 'R', targetTaskId: 'R', afterTaskId: null }),
    );
  });

  it('moves the stored parent at the edge of the displayed rows', () => {
    expect(service.moveInDisplay('X', false, true)).toBe(true);
    expect(taskService.moveDown).toHaveBeenCalledOnceWith('R', undefined, true);
    expect(service.moveInDisplay('G', true, false)).toBe(true);
    expect(taskService.moveUp).toHaveBeenCalledOnceWith('R', undefined, false);
    expect(store.dispatch).not.toHaveBeenCalled();
  });

  it('leaves top-level tasks to the stored-order move', () => {
    expect(service.moveInDisplay('R', true, false)).toBe(false);
    expect(store.dispatch).not.toHaveBeenCalled();
  });
});
