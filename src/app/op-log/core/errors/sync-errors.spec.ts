import { OpLog } from '../../../core/log';
import { DecompressError, InvalidDataSPError } from './sync-errors';

describe('sync errors', () => {
  beforeEach(() => {
    spyOn(OpLog, 'log').and.stub();
    spyOn(OpLog, 'err').and.stub();
  });

  // NOTE: InvalidDataSPError (and the other moved provider errors) no
  // longer log on construction (they were moved into @sp/sync-providers).
  // Privacy guarantee for those classes is now "no log = no leak" and is
  // covered by packages/sync-providers/tests/errors.spec.ts. App-side
  // privacy responsibility shifts entirely to catch-site logging.
  it('does not log on construction for provider errors (privacy invariant after PR 5a)', () => {
    new InvalidDataSPError({
      responseName: 'sync-response',
      status: 400,
      payload: { title: 'secret task' },
    });

    expect((OpLog.log as jasmine.Spy).calls.count()).toBe(0);
  });

  it('does not log on construction for DecompressError', () => {
    // Privacy responsibility shifts to catch-site logging after PR 5a;
    // .message may still contain the inner error's text — callers must
    // not log .message directly via OP_LOG_SYNC_LOGGER (the SyncLogger
    // privacy contract bans raw user data; toSyncLogError sanitizes).
    new DecompressError(new Error('placeholder inner error'));

    expect((OpLog.log as jasmine.Spy).calls.count()).toBe(0);
  });
});
