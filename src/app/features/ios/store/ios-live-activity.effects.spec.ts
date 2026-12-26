import { createAction } from '@ngrx/store';
import { BehaviorSubject, Subject } from 'rxjs';
import { loadAllData } from '../../../root-store/meta/load-all-data.action';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { setCurrentTask } from '../../tasks/store/task.actions';
import {
  IosLiveActivityTask,
  shouldSyncIosLiveActivityForAction,
  syncIosLiveActivityFromTriggers,
} from './ios-live-activity.effects';

describe('IosLiveActivityEffects', () => {
  it('syncs starts, title changes, and stops without sending elapsed-time ticks', async () => {
    const triggers$ = new Subject<void>();
    const currentTask$ = new BehaviorSubject<IosLiveActivityTask | null>(null);
    const sync = jasmine.createSpy('sync').and.resolveTo(undefined);
    const subscription = syncIosLiveActivityFromTriggers(
      triggers$,
      currentTask$,
      sync,
    ).subscribe();

    currentTask$.next({ id: 'task-1', title: 'Write tests' });
    triggers$.next();
    await Promise.resolve();
    expect(sync).toHaveBeenCalledOnceWith({ id: 'task-1', title: 'Write tests' });

    // Time-spent changes don't alter the Live Activity snapshot or call the bridge.
    currentTask$.next({ id: 'task-1', title: 'Write tests' });
    triggers$.next();
    await Promise.resolve();
    expect(sync).toHaveBeenCalledTimes(1);

    currentTask$.next({ id: 'task-1', title: 'Review tests' });
    triggers$.next();
    await Promise.resolve();
    expect(sync).toHaveBeenCalledWith({ id: 'task-1', title: 'Review tests' });

    currentTask$.next(null);
    triggers$.next();
    await Promise.resolve();
    expect(sync).toHaveBeenCalledWith(null);
    subscription.unsubscribe();
  });

  it('only reacts to local timer and task-title/removal actions', () => {
    const timeTick = createAction('[TimeTracking] Tick')();
    const titleChange = TaskSharedActions.updateTask({
      task: { id: 'task-1', changes: { title: 'Renamed' } },
    });

    expect(
      shouldSyncIosLiveActivityForAction(setCurrentTask({ id: 'task-1' })),
    ).toBeTrue();
    expect(shouldSyncIosLiveActivityForAction({ type: loadAllData.type })).toBeTrue();
    expect(shouldSyncIosLiveActivityForAction(titleChange)).toBeTrue();
    expect(shouldSyncIosLiveActivityForAction(timeTick)).toBeFalse();
  });

  it('keeps processing later updates after a native bridge failure', async () => {
    const triggers$ = new Subject<void>();
    const currentTask$ = new BehaviorSubject<IosLiveActivityTask | null>({
      id: 'task-1',
      title: 'Write tests',
    });
    const sync = jasmine
      .createSpy('sync')
      .and.returnValues(
        Promise.reject(new Error('bridge unavailable')),
        Promise.resolve(),
      );
    const subscription = syncIosLiveActivityFromTriggers(
      triggers$,
      currentTask$,
      sync,
    ).subscribe();

    triggers$.next();
    await Promise.resolve();
    currentTask$.next({ id: 'task-1', title: 'Review tests' });
    triggers$.next();
    await Promise.resolve();

    expect(sync).toHaveBeenCalledTimes(2);
    subscription.unsubscribe();
  });
});
