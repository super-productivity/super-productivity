import { waitUntilOutsideSyncWindow } from './wait-until-outside-sync-window';

describe('waitUntilOutsideSyncWindow', () => {
  it('waits while the live window is open even if the observable replays false', async () => {
    let isInSyncWindow = true;
    let isResolved = false;
    const waiting = waitUntilOutsideSyncWindow(() => isInSyncWindow).then(() => {
      isResolved = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(isResolved).toBe(false);

    isInSyncWindow = false;
    await waiting;
    expect(isResolved).toBe(true);
  });

  it('resolves immediately when the live window is closed', async () => {
    await expectAsync(waitUntilOutsideSyncWindow(() => false)).toBeResolved();
  });
});
