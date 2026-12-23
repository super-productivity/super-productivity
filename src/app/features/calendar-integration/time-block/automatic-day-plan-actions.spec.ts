import { TestBed } from '@angular/core/testing';
import { Action, provideStore, Store } from '@ngrx/store';
import { provideEffects } from '@ngrx/effects';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import {
  isAutomaticDayPlanAction,
  markAutomaticDayPlanAction,
} from './automatic-day-plan-actions';

describe('automatic day plan actions', () => {
  it('keeps the mark through the real store, and out of the payload', () => {
    TestBed.configureTestingModule({ providers: [provideStore({}), provideEffects()] });
    const received: Action[] = [];
    const sub = TestBed.inject(LOCAL_ACTIONS).subscribe((a) => received.push(a));
    const create = (): Action =>
      TaskSharedActions.planTasksForToday({ taskIds: ['t1'], today: '2026-05-14' });

    TestBed.inject(Store).dispatch(markAutomaticDayPlanAction(create()));
    TestBed.inject(Store).dispatch(create());

    expect(received.map(isAutomaticDayPlanAction)).toEqual([true, false]);
    expect(JSON.stringify(received[0])).toBe(JSON.stringify(received[1]));
    sub.unsubscribe();
  });
});
