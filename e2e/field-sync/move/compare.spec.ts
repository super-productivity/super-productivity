import { expect, test } from '@playwright/test';
import { makeAccount, State } from './account';
import { differences } from './compare';

/** The comparison notices a change in each part of the data, and nothing where none is. */
const PLANTED: [part: string, change: (s: State) => void][] = [
  ['task', (s) => (s['task'].entities['open-1'].title = 'x')],
  ['project', (s) => delete s['project'].entities['proj-4']],
  ['tag', (s) => (s['tag'].entities['tag-2'].title = 'x')],
  ['globalConfig', (s) => (s['globalConfig'].misc.isDisableAnimations = 'x')],
  ['note', (s) => (s['note'].entities['note-2'].content = 'x')],
  ['issueProvider', (s) => (s['issueProvider'].entities['ip-JIRA'].isEnabled = 'x')],
  ['planner', (s) => (s['planner'].days['2099-01-01'] = ['open-1'])],
  ['boards', (s) => (s['boards'].boardCfgs[0].panels[0].title = 'x')],
  ['metric', (s) => (Object.values(s['metric'].entities as State)[0].impact = 99)],
  ['simpleCounter', (s) => (s['simpleCounter'].entities['COFFEE_COUNTER'].title = 'x')],
  ['taskRepeatCfg', (s) => (s['taskRepeatCfg'].entities['repeat-1'].title = 'x')],
  ['menuTree', (s) => (s['menuTree'].projectTree[1].name = 'x')],
  ['timeTracking', (s) => (s['timeTracking'].project['proj-1']['2026-07-18'].e = 9)],
  ['pluginUserData', (s) => (s['pluginUserData'][0].data = 'x')],
  ['pluginMetadata', (s) => (s['pluginMetadata'][0].isEnabled = 'x')],
  ['reminders', (s) => (s['reminders'][0].title = 'x')],
  ['section', (s) => s['section'].entities['section-2'].taskIds.pop()],
  ['archiveYoung', (s) => delete s['archiveYoung'].task.entities['done-1']],
  ['archiveOld', (s) => (s['archiveOld'].task.entities['done-3'].timeSpent = 1)],
];

test('the comparison notices one change in each of the 19 parts', () => {
  const account = makeAccount();
  expect(PLANTED.map(([part]) => part).sort()).toEqual(Object.keys(account).sort());
  expect(differences(account, structuredClone(account))).toEqual([]);
  for (const [part, change] of PLANTED) {
    const other = structuredClone(account);
    change(other);
    expect(differences(account, other).length, part).toBeGreaterThan(0);
  }
});
