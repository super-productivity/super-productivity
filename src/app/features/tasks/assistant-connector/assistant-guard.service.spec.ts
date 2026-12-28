import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { selectEnabledIssueProviders } from '../../issue/store/issue-provider.selectors';
import { IssueProvider } from '../../issue/issue.model';
import { selectCurrentTaskId, selectTaskEntities } from '../store/task.selectors';
import { DEFAULT_TASK, Task } from '../task.model';
import { AssistantGuardService } from './assistant-guard.service';

describe('AssistantGuardService', () => {
  const task = (id: string, more: Partial<Task> = {}): Task =>
    ({ ...DEFAULT_TASK, id, title: id, projectId: 'P', ...more }) as Task;
  let guard: AssistantGuardService;
  let store: MockStore;

  const set = (tasks: Task[], providers: object[] = [], current?: string): void => {
    store.overrideSelector(
      selectTaskEntities,
      Object.fromEntries(tasks.map((t) => [t.id, t])),
    );
    store.overrideSelector(selectEnabledIssueProviders, providers as IssueProvider[]);
    store.overrideSelector(selectCurrentTaskId, current ?? null);
    store.refreshState();
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideMockStore({
          selectors: [
            { selector: selectTaskEntities, value: {} },
            { selector: selectEnabledIssueProviders, value: [] },
            { selector: selectCurrentTaskId, value: null },
          ],
        }),
      ],
    });
    store = TestBed.inject(MockStore);
    guard = TestBed.inject(AssistantGuardService);
  });

  it('leaves an ordinary account free', () => {
    const plain = task('a', { dueWithTime: 1 });
    set([plain]);
    expect(guard.whyFixed(plain)).toBeUndefined();
    expect(guard.whyProjectFixed('P')).toBeUndefined();
    expect(guard.noTime + guard.noDay).toBe('');
  });

  it('protects the whole family of a linked task, and its tags', () => {
    const parent = task('p', { issueId: 'i', subTaskIds: ['s'], tagIds: ['T'] });
    const sub = task('s', { parentId: 'p' });
    const other = task('o', { subTaskIds: ['x'] });
    const linkedSub = task('x', { parentId: 'o', issueId: 'j' });
    set([parent, sub, other, linkedSub]);
    for (const t of [parent, sub, other, linkedSub])
      expect(guard.whyFixed(t)).toMatch(/linked to an issue/);
    expect([...guard.linkedTagIds()]).toEqual(['T']);
  });

  it('protects what is or would be shown in a calendar', () => {
    const timed = task('t', { dueWithTime: 1 });
    const planned = task('d', { dueDay: '2026-12-28' });
    set([timed, planned], [{ pluginConfig: { isAutoTimeBlock: true } }]);
    expect(guard.whyFixed(timed)).toMatch(/calendar/);
    expect(guard.whyFixed(planned)).toBeUndefined();
    expect(guard.noTime).not.toBe('');
    expect(guard.noDay).toBe('');
    set(
      [timed, planned],
      [{ pluginConfig: { isAutoTimeBlock: true, isAutoTimeBlockAllDay: true } }],
    );
    expect(guard.whyFixed(planned)).toMatch(/calendar/);
    expect(guard.noDay).not.toBe('');
  });

  it('protects the tracked task while sessions go into a calendar', () => {
    const tracked = task('t');
    set([tracked], [{ pluginConfig: { isLogWorkSessions: true } }], 't');
    expect(guard.whyFixed(tracked)).toMatch(/calendar/);
    // Another device may be tracking it.
    set([tracked], [{ pluginConfig: { isLogWorkSessions: true } }]);
    expect(guard.whyFixed(tracked)).toBeUndefined();
    expect(guard.noTitle).not.toBe('');
  });

  it('protects projects whose new tasks are created elsewhere', () => {
    set(
      [],
      [
        { defaultProjectId: 'A', pluginConfig: { isAutoCreateIssues: true } },
        { defaultProjectId: 'B', issueProviderKey: 'PLAINSPACE' },
        { defaultProjectId: 'C', issueProviderKey: 'JIRA' },
      ],
    );
    expect(guard.whyProjectFixed('A')).toBeDefined();
    expect(guard.whyProjectFixed('B')).toBeDefined();
    expect(guard.whyProjectFixed('C')).toBeUndefined();
    expect(guard.whyProjectFixed(null)).toBeUndefined();
  });
});
