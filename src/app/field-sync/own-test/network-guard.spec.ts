import { NetworkGuard } from './network-guard';

describe('the network of the test app', () => {
  const server = 'https://sync.example.org';
  let asked: string[];
  let answers: Record<string, unknown>;
  let isQuiet: boolean;
  let guard: NetworkGuard;
  beforeEach(() => {
    asked = [];
    answers = { [server]: { isFieldSync: true, plainspaceUrl: null } };
    isQuiet = true;
    guard = new NetworkGuard({
      isQuiet: () => isQuiet,
      page: 'https://app.example.org/app/index.html',
      ask: async (url) => {
        asked.push(url);
        const { origin } = new URL(url);
        if (!(origin in answers)) throw new TypeError('Failed to fetch');
        return answers[origin];
      },
    });
  });

  it('lets its own files and local data through without asking anybody', async () => {
    await guard.check('assets/i18n/en.json');
    await guard.check('https://app.example.org/app/main.js');
    await guard.check('data:text/plain,x');
    await guard.check('blob:https://app.example.org/1');
    guard.checkNow('assets/icons/sync.svg');
    expect(asked).toEqual([]);
  });

  it('talks to a server that says it does field sync, and asks it once', async () => {
    await guard.check(`${server}/api/field-sync`);
    await guard.check(`${server}/api/sync/status`);
    expect(asked).toEqual([`${server}/api/server-info`]);
    expect(() => guard.checkNow(`wss://sync.example.org/api/sync/ws`)).not.toThrow();
  });

  it('never talks to a server that does not say so, whatever is switched on', async () => {
    const real = 'https://real.example.org';
    answers[real] = { plainspaceUrl: null };
    for (isQuiet of [true, false])
      for (const path of ['/api/sync/ops', '/api/sync/data', '/api/connect/start'])
        await expectAsync(guard.check(real + path)).toBeRejectedWithError(
          /does not talk to real/,
        );
    expect(asked.every((url) => url === `${real}/api/server-info`)).toBe(true);
  });

  it('does not even ask the official one', async () => {
    for (isQuiet of [true, false]) {
      await expectAsync(
        guard.check('https://sync.super-productivity.com/api/sync/ops'),
      ).toBeRejectedWithError(/does not talk to sync\.super/);
      expect(() =>
        guard.checkNow('wss://sync.super-productivity.com/api/sync/ws'),
      ).toThrowError(/does not talk to sync\.super/);
    }
    expect(asked).toEqual([]);
  });

  it('leaves everybody else alone, unless this is the app that somebody works with', async () => {
    const jira = 'https://jira.example.org';
    answers[jira] = undefined;
    await expectAsync(guard.check(`${jira}/rest/api/2/issue`)).toBeRejectedWithError(
      /switched off here/,
    );
    expect(() => guard.checkNow(`${jira}/rest/api/2/issue`)).toThrowError(/switched off/);
    isQuiet = false;
    await guard.check(`${jira}/rest/api/2/issue`);
    guard.checkNow(`${jira}/rest/api/2/issue`);
  });

  it('asks again when a server could not be reached or was updated', async () => {
    delete answers[server];
    await expectAsync(guard.check(`${server}/api/field-sync`)).toBeRejected();
    answers[server] = {};
    await expectAsync(guard.check(`${server}/api/field-sync`)).toBeRejected();
    answers[server] = { isFieldSync: true };
    await guard.check(`${server}/api/field-sync`);
  });
});
