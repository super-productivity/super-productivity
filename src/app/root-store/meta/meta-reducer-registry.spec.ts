import { META_REDUCERS } from './meta-reducer-registry';
import { reducerFailureGuardMetaReducer } from './reducer-failure-guard.meta-reducer';

describe('META_REDUCERS registry', () => {
  it('keeps the failure guard outermost, so a throw never reaches the others (#10195)', () => {
    expect(META_REDUCERS[0]).toBe(reducerFailureGuardMetaReducer);
  });
});
