import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { selectTaskEntities } from '../store/task.selectors';
import { DEFAULT_TASK, Task } from '../task.model';
import { createAddSubTaskAction } from './create-add-sub-task-action';

describe('createAddSubTaskAction()', () => {
  const task = (id: string, subTaskIds: string[] = []): Task => ({
    ...DEFAULT_TASK,
    id,
    projectId: 'p',
    subTaskIds,
  });
  let store: MockStore;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideMockStore()] });
    store = TestBed.inject(MockStore);
    store.overrideSelector(selectTaskEntities, {
      childless: task('childless'),
      parent: task('parent', ['existing']),
    });
  });

  it('keeps a further subtask from taking over the parent times', () => {
    const action = createAddSubTaskAction(store, {
      task: task('new'),
      parentId: 'parent',
      isIgnoreShortSyntax: true,
    });

    expect(action.isIgnoreParentTimes).toBe(true);
    expect(action.isIgnoreShortSyntax).toBe(true);
    expect(action.parentId).toBe('parent');
    expect(action.task.id).toBe('new');
  });

  for (const parentId of ['childless', 'unknown']) {
    it(`adds no marker for a ${parentId} parent`, () => {
      const action = createAddSubTaskAction(store, { task: task('new'), parentId });

      expect('isIgnoreParentTimes' in action).toBe(false);
    });
  }
});
