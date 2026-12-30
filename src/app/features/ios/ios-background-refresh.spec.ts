import { fakeAsync, tick } from '@angular/core/testing';
import {
  handleIosBackgroundRefresh,
  readBackgroundRefreshLog,
  REMINDERS_SETTLE_MS,
} from './ios-background-refresh';

describe('handleIosBackgroundRefresh', () => {
  let calls: string[];
  const plugin = {
    answer: async ({ id }: { id: string }): Promise<void> =>
      void calls.push(`answer ${id}`),
    finish: async ({ id, result }: { id: string; result: string }): Promise<void> =>
      void calls.push(`finish ${id} ${result}`),
  };

  beforeEach(() => (calls = []));

  it('gives the reminders time to be set before it finishes', fakeAsync(() => {
    void handleIosBackgroundRefresh('a', {
      plugin,
      sync: async () => 'InSync',
      msSinceAppStart: () => 60_000,
    });
    tick(REMINDERS_SETTLE_MS - 1);
    expect(calls).toEqual(['answer a']);
    tick(1);
    expect(calls).toEqual(['answer a', 'finish a InSync']);
  }));

  it('waits longer when the app has only just started', fakeAsync(() => {
    void handleIosBackgroundRefresh('a', {
      plugin,
      sync: async () => 'InSync',
      msSinceAppStart: () => 1000,
    });
    tick(6999);
    expect(calls).toEqual(['answer a']);
    tick(1);
    expect(calls.length).toBe(2);
  }));

  it('hands the time back when the sync throws', async () => {
    await handleIosBackgroundRefresh('a', {
      plugin,
      sync: async () => {
        throw new Error('x');
      },
      msSinceAppStart: () => 60_000,
    });
    expect(calls).toEqual(['answer a', 'finish a ERROR']);
  });
});

describe('readBackgroundRefreshLog', () => {
  it('lists the newest wake-up first', async () => {
    const text = await readBackgroundRefreshLog({
      readLog: async () => ({
        entries: [
          { at: '1', event: 'closed' },
          { at: '2', event: 'woken', sync: 'InSync' },
        ],
      }),
    });
    expect(text).toBe('2 woken {"sync":"InSync"}\n1 closed {}');
  });
});
