import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { selectTaskEntities } from '../features/tasks/store/task.selectors';
import { DEFAULT_TASK, Task } from '../features/tasks/task.model';
import { TaskService } from '../features/tasks/task.service';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';
import { PluginBridgeTaskUpdateService } from './plugin-bridge-task-update.service';

describe('PluginBridgeTaskUpdateService', () => {
  const dueWithTime = 1_778_590_800_000;
  const HOUR = 60 * 60 * 1000;
  const TEN_MINUTES = 10 * 60 * 1000;
  let service: PluginBridgeTaskUpdateService;
  let taskService: jasmine.SpyObj<TaskService>;
  let dispatchSpy: jasmine.Spy;

  const setTask = (fields: Partial<Task>): void => {
    TestBed.inject(MockStore).overrideSelector(selectTaskEntities, {
      t1: { ...DEFAULT_TASK, id: 't1', title: 'Task', projectId: 'p1', ...fields },
    });
  };

  beforeEach(() => {
    taskService = jasmine.createSpyObj<TaskService>('TaskService', ['update']);
    TestBed.configureTestingModule({
      providers: [provideMockStore(), { provide: TaskService, useValue: taskService }],
    });
    service = TestBed.inject(PluginBridgeTaskUpdateService);
    dispatchSpy = spyOn(TestBed.inject(MockStore), 'dispatch');
  });

  it('moves the reminder with the time and keeps its offset', () => {
    setTask({ dueWithTime, remindAt: dueWithTime - TEN_MINUTES });

    service.update('t1', { dueWithTime: dueWithTime + HOUR, title: 'Later' }, true);

    expect(taskService.update).toHaveBeenCalledOnceWith(
      't1',
      {
        dueWithTime: dueWithTime + HOUR,
        title: 'Later',
        remindAt: dueWithTime + HOUR - TEN_MINUTES,
      },
      true,
    );
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('dismisses the reminder when the time is removed', () => {
    setTask({ dueWithTime, remindAt: dueWithTime });

    service.update('t1', { dueWithTime: null }, false);

    expect(taskService.update).toHaveBeenCalledOnceWith(
      't1',
      { dueWithTime: null },
      false,
    );
    expect(dispatchSpy).toHaveBeenCalledOnceWith(
      TaskSharedActions.dismissReminderOnly({ id: 't1', isSkipSnack: true }),
    );
  });

  // The plugin API maps null to undefined, which JSON drops from the synced update.
  it('dismisses the reminder a plugin clears itself', () => {
    setTask({ dueWithTime, remindAt: dueWithTime });

    service.update('t1', { remindAt: undefined }, false);

    expect(taskService.update).toHaveBeenCalledOnceWith(
      't1',
      { remindAt: undefined },
      false,
    );
    expect(dispatchSpy).toHaveBeenCalledOnceWith(
      TaskSharedActions.dismissReminderOnly({ id: 't1', isSkipSnack: true }),
    );
  });

  it('adds no reminder to a task that had none', () => {
    setTask({});

    service.update('t1', { dueWithTime }, false);

    expect(taskService.update).toHaveBeenCalledOnceWith('t1', { dueWithTime }, false);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });

  it('keeps the reminder the plugin sets itself', () => {
    setTask({ dueWithTime, remindAt: dueWithTime });
    const updates = { dueWithTime: dueWithTime + HOUR, remindAt: dueWithTime + 1 };

    service.update('t1', updates, false);

    expect(taskService.update).toHaveBeenCalledOnceWith('t1', updates, false);
    expect(dispatchSpy).not.toHaveBeenCalled();
  });
});
