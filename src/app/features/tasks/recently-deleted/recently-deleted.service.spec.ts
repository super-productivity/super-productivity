import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { RecentlyDeletedService } from './recently-deleted.service';
import { RecentlyDeletedStoreService } from './recently-deleted-store.service';
import {
  RECENTLY_DELETED_RETENTION_MS,
  RecentlyDeletedEntry,
} from './recently-deleted.util';
import { createTask } from '../task.test-helper';
import { Task } from '../task.model';
import { Project } from '../../project/project.model';
import { selectProjectFeatureState } from '../../project/store/project.selectors';
import { INBOX_PROJECT } from '../../project/project.const';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { SnackService } from '../../../core/snack/snack.service';
import { SnackParams } from '../../../core/snack/snack.model';
import { TaskService } from '../task.service';
import { of } from 'rxjs';

class FakeRecentlyDeletedStore {
  entries = new Map<string, RecentlyDeletedEntry>();
  isFailing = false;
  /** Makes puts slower than deletes, so unordered writes would interleave. */
  putDelayMs = 0;

  async getAll(): Promise<RecentlyDeletedEntry[]> {
    this._maybeFail();
    return [...this.entries.values()];
  }

  async applyChanges(puts: RecentlyDeletedEntry[], deleteIds: string[]): Promise<void> {
    this._maybeFail();
    if (this.putDelayMs && puts.length) {
      await new Promise((r) => setTimeout(r, this.putDelayMs));
    }
    puts.forEach((e) => this.entries.set(e.id, e));
    deleteIds.forEach((id) => this.entries.delete(id));
  }

  emptiedAt = 0;

  getEmptiedAt(): number {
    return this.emptiedAt;
  }

  async clear(emptiedAt: number): Promise<void> {
    this.emptiedAt = emptiedAt;
    this.entries.clear();
  }

  private _maybeFail(): void {
    if (this.isFailing) throw new Error('idb down');
  }
}

const NOW = 1_700_000_000_000;

const deleteAction = (
  id: string,
  title = id,
): ReturnType<typeof TaskSharedActions.deleteTask> =>
  TaskSharedActions.deleteTask({ task: { ...createTask({ id, title }), subTasks: [] } });

describe('RecentlyDeletedService', () => {
  let service: RecentlyDeletedService;
  let store: FakeRecentlyDeletedStore;
  let dispatch: jasmine.Spy;
  let taskEntities: Record<string, Task>;
  let projectState: { entities: Record<string, Partial<Project>> };
  let snack: jasmine.SpyObj<SnackService>;
  let taskService: jasmine.SpyObj<TaskService>;

  beforeEach(() => {
    store = new FakeRecentlyDeletedStore();
    dispatch = jasmine.createSpy('dispatch');
    taskEntities = {};
    projectState = { entities: { p1: { id: 'p1' } } };
    snack = jasmine.createSpyObj('SnackService', ['open']);
    taskService = jasmine.createSpyObj('TaskService', [
      'getByIdWithSubTaskData$',
      'remove',
    ]);
    TestBed.configureTestingModule({
      providers: [
        RecentlyDeletedService,
        { provide: RecentlyDeletedStoreService, useValue: store },
        { provide: SnackService, useValue: snack },
        { provide: TaskService, useValue: taskService },
        {
          provide: Store,
          useValue: {
            dispatch,
            selectSignal: (selector: unknown) => () =>
              selector === selectProjectFeatureState ? projectState : taskEntities,
          },
        },
      ],
    });
    service = TestBed.inject(RecentlyDeletedService);
  });

  it('records a delete and drops it again on a later restore', async () => {
    await service.recordAction(deleteAction('a'), NOW, NOW);
    expect([...store.entries.keys()]).toEqual(['a']);

    await service.recordAction(
      TaskSharedActions.restoreTask({ task: createTask({ id: 'a' }), subTasks: [] }),
      NOW,
      NOW,
    );
    expect(store.entries.size).toBe(0);
  });

  it('does not record a delete that is already past the retention', async () => {
    await service.recordAction(
      deleteAction('old'),
      NOW - RECENTLY_DELETED_RETENTION_MS - 1,
      NOW,
    );
    expect(store.entries.size).toBe(0);
  });

  it('returns entries newest first and purges expired ones', async () => {
    await service.recordAction(deleteAction('older'), NOW - 2000, NOW - 2000);
    await service.recordAction(deleteAction('newer'), NOW - 1000, NOW - 1000);
    await service.recordAction(deleteAction('newest'), NOW, NOW);

    const later = NOW + RECENTLY_DELETED_RETENTION_MS - 1500;
    const entries = await service.getEntries(later);

    expect(entries.map((e) => e.id)).toEqual(['newest', 'newer']);
    expect(store.entries.has('older')).toBeFalse();
  });

  it('restores through the existing restoreTask action and removes the entry', async () => {
    await service.recordAction(deleteAction('a', 'Task A'), NOW, NOW);
    const [entry] = await service.getEntries(NOW);

    await service.restore(entry);

    const action = dispatch.calls.mostRecent().args[0];
    expect(action.type).toBe(TaskSharedActions.restoreTask.type);
    expect(action.task.id).toBe('a');
    expect(action.restoreToToday).toBeUndefined();
    expect(store.entries.size).toBe(0);
  });

  it('restores a task whose project was archived into the Inbox', async () => {
    projectState = { entities: { p1: { id: 'p1', isArchived: true } } };
    await service.recordAction(
      TaskSharedActions.deleteTask({
        task: { ...createTask({ id: 'a', title: 'A', projectId: 'p1' }), subTasks: [] },
      }),
      NOW,
      NOW,
    );
    const [entry] = await service.getEntries(NOW);

    await service.restore(entry);

    expect(dispatch.calls.mostRecent().args[0].task.projectId).toBe(INBOX_PROJECT.id);
  });

  it('keeps writes in call order even when a put is slower than a delete', async () => {
    store.putDelayMs = 5;
    const restoreA = TaskSharedActions.restoreTask({
      task: createTask({ id: 'a' }),
      subTasks: [],
    });

    const deleting = service.recordAction(deleteAction('a'), NOW, NOW);
    await service.recordAction(restoreA, NOW, NOW);
    await deleting;

    expect(store.entries.size).toBe(0);
  });

  it('empty() clears the trash without dispatching anything', async () => {
    await service.recordAction(deleteAction('a'), NOW, NOW);
    await service.empty();
    expect(store.entries.size).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  // A USE_REMOTE replay re-applies deletes the user already emptied.
  it('does not record again deletes made before the last empty()', async () => {
    await service.recordAction(deleteAction('a'), NOW - 1000, NOW);
    await service.empty(NOW);

    await service.recordAction(deleteAction('a'), NOW - 1000, NOW + 5);
    await service.recordAction(deleteAction('b'), NOW + 1, NOW + 5);

    expect([...store.entries.keys()]).toEqual(['b']);
  });

  it('restore() offers an Undo that deletes the task again', async () => {
    await service.recordAction(deleteAction('a', 'Task A'), NOW, NOW);
    const [entry] = await service.getEntries(NOW);
    const restored = { ...createTask({ id: 'a' }), subTasks: [] };
    taskService.getByIdWithSubTaskData$.and.returnValue(of(restored));

    await service.restore(entry);
    (snack.open.calls.mostRecent().args[0] as SnackParams).actionFn!();

    expect(taskService.remove).toHaveBeenCalledOnceWith(restored);
  });

  it('drops expired entries on the first write, even if the trash is never opened', async () => {
    store.entries.set('old', {
      id: 'old',
      task: createTask({ id: 'old' }),
      subTasks: [],
      deletedAt: NOW - RECENTLY_DELETED_RETENTION_MS - 1,
    } as RecentlyDeletedEntry);

    await service.recordAction(deleteAction('a'), NOW, NOW);

    expect([...store.entries.keys()]).toEqual(['a']);
  });

  it('keeps a re-delete whose id still has an expired entry from an earlier session', async () => {
    store.entries.set('a', {
      id: 'a',
      task: createTask({ id: 'a' }),
      subTasks: [],
      deletedAt: NOW - RECENTLY_DELETED_RETENTION_MS - 1,
    } as RecentlyDeletedEntry);

    await service.recordAction(deleteAction('a'), NOW, NOW);

    expect(store.entries.get('a')?.deletedAt).toBe(NOW);
  });

  it('retries the first-write purge after a failed write', async () => {
    store.entries.set('old', {
      id: 'old',
      task: createTask({ id: 'old' }),
      subTasks: [],
      deletedAt: NOW - RECENTLY_DELETED_RETENTION_MS - 1,
    } as RecentlyDeletedEntry);
    const applyChanges = store.applyChanges.bind(store);
    let calls = 0;
    spyOn(store, 'applyChanges').and.callFake((puts, ids) =>
      calls++ === 0 ? Promise.reject(new Error('idb down')) : applyChanges(puts, ids),
    );

    await service.recordAction(deleteAction('a'), NOW, NOW);
    await service.recordAction(deleteAction('b'), NOW, NOW);

    expect(store.entries.has('old')).toBeFalse();
  });
});
