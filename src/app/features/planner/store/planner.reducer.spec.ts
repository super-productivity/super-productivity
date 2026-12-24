import { plannerInitialState, plannerReducer } from './planner.reducer';
import { PlannerActions } from './planner.actions';
import { DEFAULT_TASK } from '../../tasks/task.model';

describe('Planner Reducer', () => {
  describe('an unknown action', () => {
    it('should return the previous state', () => {
      const action = {} as any;
      const result = plannerReducer(plannerInitialState, action);
      expect(result).toBe(plannerInitialState);
    });
  });

  describe('cleanupOldPlannerDays', () => {
    const cleanup = PlannerActions.cleanupOldPlannerDays({ today: '2026-05-11' });

    it('drops the days up to today and leaves the days to come alone', () => {
      const later = { ['2026-05-12']: ['deleted', 'a'], ['2026-06-01']: ['b'] };
      const result = plannerReducer(
        {
          ...plannerInitialState,
          days: { ['2026-05-10']: ['x'], ['2026-05-11']: ['y'], ...later },
        },
        cleanup,
      );

      expect(result.days).toEqual(later);
    });

    it('keeps the state when no day is over', () => {
      const state = { ...plannerInitialState, days: { ['2026-05-12']: ['a'] } };

      expect(plannerReducer(state, cleanup)).toBe(state);
    });
  });

  describe('moveBeforeTask', () => {
    it('should do nothing when the target does not exist', () => {
      const action = PlannerActions.moveBeforeTask({
        fromTask: { ...DEFAULT_TASK, id: '1', projectId: 'test' },
        toTaskId: '2',
      });
      const result = plannerReducer(
        {
          ...plannerInitialState,
          days: {
            someDay: [],
          },
        },
        action,
      );
      expect(result).toEqual({
        ...plannerInitialState,
        days: {
          someDay: [],
        },
      });
    });

    it('should move to index before target task', () => {
      const action = PlannerActions.moveBeforeTask({
        fromTask: { ...DEFAULT_TASK, id: '1', projectId: 'test' },
        toTaskId: '2',
      });
      const result = plannerReducer(
        {
          ...plannerInitialState,
          days: {
            someDay: ['2'],
          },
        },
        action,
      );
      expect(result).toEqual({
        ...plannerInitialState,
        days: {
          someDay: ['1', '2'],
        },
      });
    });
  });

  // NOTE: planTaskForDay is now tested in planner-shared.reducer.spec.ts
});
