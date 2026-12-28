import { TestBed } from '@angular/core/testing';
import { updateGlobalConfigSection } from '../../../features/config/store/global-config.actions';
import { IssueProviderActions } from '../../../features/issue/store/issue-provider.actions';
import {
  addProject,
  updateProject,
} from '../../../features/project/store/project.actions';
import { DEFAULT_PROJECT } from '../../../features/project/project.const';
import {
  upsertPluginMetadata,
  upsertPluginUserData,
} from '../../../plugins/store/plugin.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { ActionType } from '../../core/action-types.enum';
import { EntityType, Operation } from '../../core/operation.types';
import { isAboutTasks, isTaskText } from '../../encryption/task-texts.util';
import { OperationLogStoreService } from '../../persistence/operation-log-store.service';
import { StateSnapshotService } from '../../backup/state-snapshot.service';
import { createLWWUpdateOp } from '../../sync/lww-update-op.util';
import { ACTS, makeWorld, PairCtx } from './sync-fuzz/pairs-acts';
import { act, world } from './sync-fuzz/pairs-engine';
import { SyncFuzzHarness } from './sync-fuzz/sync-fuzz-harness';

/**
 * Plays one of every change the app knows, in an account with a login wherever one can be, and
 * looks for it in everything that would be locked with the salt of the tasks.
 */
const SECRET = 'geheim-4711';
const isSecretIn = (value: unknown): boolean =>
  /geheim-4711|example\.com\/\w+\.ics/.test(JSON.stringify(value) ?? '');

const putLoginsEverywhere = async (c: PairCtx): Promise<void> => {
  await makeWorld(c);
  await c.dispatch(
    addProject({
      project: {
        ...DEFAULT_PROJECT,
        id: 'old',
        title: 'old',
        issueIntegrationCfgs: { JIRA: { password: SECRET } } as never,
      },
    }),
    updateProject({
      project: {
        id: 'pA',
        changes: { issueIntegrationCfgs: { CALDAV: { password: SECRET } } as never },
      },
    }),
    IssueProviderActions.updateIssueProvider({
      issueProvider: { id: 'i1', changes: { password: SECRET } as never },
    }),
    updateGlobalConfigSection({
      sectionKey: 'misc',
      sectionCfg: { ...c.s.globalConfig.misc, unsplashApiKey: SECRET },
    }),
    updateGlobalConfigSection({
      sectionKey: 'sync',
      sectionCfg: { captureKey: { v: 1, privateKeyPkcs8: SECRET, publicKeySpki: '' } },
    }),
    upsertPluginUserData({ pluginUserData: { id: 'p', data: SECRET } }),
    upsertPluginMetadata({ pluginMetadata: { id: 'p', isEnabled: true } }),
  );
};
const deleteProvider = (c: PairCtx): Promise<void> =>
  c.dispatch(
    TaskSharedActions.deleteIssueProvider({
      issueProviderId: 'i1',
      taskIdsToUnlink: ['t'],
    }),
  );
const TYPES: Record<string, EntityType> = {
  task: 'TASK',
  project: 'PROJECT',
  tag: 'TAG',
  note: 'NOTE',
  taskRepeatCfg: 'TASK_REPEAT_CFG',
  issueProvider: 'ISSUE_PROVIDER',
  simpleCounter: 'SIMPLE_COUNTER',
  metric: 'METRIC',
  section: 'SECTION',
};

/** Kinds that never get the salt of the tasks, whatever is in them. */
const ALWAYS_CLOSED =
  /Boards|Metric|Simple ?Counter|MenuTree|Section|Plugin|SP_ALL|Migration|Recovery|Repair|TimeTracking|Remote Archive/;
/**
 * Not among the played ones. By their types they carry ids, positions, times, or a task, a tag or
 * a repeating task, and the search for closed fields runs on them, too. Something new has to be
 * looked at before it is added here.
 */
const ONLY_READ: string[] = [
  '[Archive] Compress Archive',
  '[Tag] Delete multiple Tags',
  '[Tag] Update Tag Order',
  '[Tag] Update Advanced Config',
  '[Task Shared] deleteTasks',
  '[Task Shared] restoreDeletedTask',
  '[Task Shared] reScheduleTaskWithTime',
  '[Task Shared] updateTasks',
  '[Task Shared] removeTasksFromTodayTag',
  '[Task Shared] addTagToTask',
  '[Task Shared] removeTagsForAllTasks',
  '[Task Shared] moveTaskInTodayTagList',
  '[Task Shared] batchUpdateForProject',
  '[Task Shared] deleteIssueProviders',
  '[Task Shared] applyShortSyntax',
  '[Task Shared] planDeadlineTasksForToday',
  '[Task Shared] clearDeadlineReminder',
  '[Task] Update Task Ui',
  '[Planner] Upsert Planner Day',
  '[Planner] Transfer Task',
  '[Planner] Move In List',
  '[Planner] Move Before Task',
  '[Project] Update Project Order',
  '[Project] Unarchive Project',
  '[Project] Reopen Project',
  '[Project] Toggle hide from menu',
  '[Project] Move Task in Backlog',
  '[Project] Move Task Up in Backlog',
  '[Project] Move Task Down in Backlog',
  '[Project] Move Task to Top in Backlog',
  '[Project] Move Task to Bottom in Backlog',
  '[Project] Auto Move Task from regular to backlog',
  '[Project] Auto Move Task from backlog to regular',
  '[Project] Move all backlog tasks to regular',
  '[TaskRepeatCfg] Update multiple TaskRepeatCfgs',
  '[TaskRepeatCfg] Delete TaskRepeatCfg',
  '[TaskRepeatCfg] Delete multiple TaskRepeatCfgs',
  '[TaskRepeatCfg] Upsert TaskRepeatCfg',
  '[Task] Update multiple Tasks (simple)',
  '[Task] Move up',
  '[Task] Move down',
  '[Task] Move to top',
  '[Task] Move to bottom',
  '[Task] RoundTimeSpentForDay',
  '[Task] Add new tags from short syntax',
  '[WorkContextMeta] Move Task Up in Today',
  '[WorkContextMeta] Move Task Down in Today',
  '[WorkContextMeta] Move Task To Top in Today',
  '[WorkContextMeta] Move Task To Bottom in Today',
  '[WorkContextMeta] Move Task in Today',
];

describe('texts of the tasks', () => {
  afterEach(() => SyncFuzzHarness.dispose());

  /** Several changes in one account, as making an account takes longest. */
  const play = async (names: string[], failed: string[]): Promise<Operation[]> => {
    const side = await world('today server');
    const device = await side.harness.addDevice('phone');
    await act(side, device, 'a', putLoginsEverywhere);
    for (const name of names)
      await act(
        side,
        device,
        'a',
        name === 'delete provider' ? deleteProvider : ACTS[name].run,
      ).catch((e: Error) => failed.push(`${name}: ${e.message}`));
    const ops: Operation[] = [];
    await side.player.as(device, async () => {
      for (const { op } of await TestBed.inject(OperationLogStoreService).getOpsAfterSeq(
        0,
      ))
        ops.push(op);
      // What a device writes when its own version wins a conflict: the whole entry.
      const state = (await TestBed.inject(
        StateSnapshotService,
      ).getStateSnapshotAsync()) as unknown as Record<string, any>;
      for (const [slice, type] of Object.entries(TYPES))
        for (const [id, entity] of Object.entries(state[slice]?.entities ?? {}))
          ops.push(createLWWUpdateOp(type, id, entity, 'c', { c: 1 }, 1));
      for (const [section, cfg] of Object.entries(state['globalConfig']))
        ops.push(createLWWUpdateOp('GLOBAL_CONFIG', section, cfg, 'c', { c: 1 }, 1));
    });
    await SyncFuzzHarness.dispose();
    return ops;
  };

  it('never have a login in them, whatever is done', async () => {
    const seen = new Set<string>();
    const leaks: string[] = [];
    const failed: string[] = [];
    let closed = 0;
    let closedAboutTasks = 0;
    const all = [...Object.keys(ACTS), 'delete provider'];
    const ACCOUNTS = 8;
    for (let i = 0; i < ACCOUNTS; i++) {
      const names = all.filter((_, k) => k % ACCOUNTS === i);
      for (const op of await play(names, failed)) {
        seen.add(op.actionType);
        if (!isSecretIn(op.payload)) continue;
        if (isTaskText(op)) leaks.push(op.actionType);
        else closed++;
        if (!isTaskText(op) && isAboutTasks(op)) closedAboutTasks++;
      }
    }
    expect(leaks).toEqual([]);
    expect(closed).toBeGreaterThan(20);
    // By their kind alone these would be open, so this test can find a login.
    expect(closedAboutTasks).toBeGreaterThan(5);
    expect(failed).toEqual([]);
    const missing = Object.values(ActionType).filter(
      (type) => !seen.has(type) && !ALWAYS_CLOSED.test(type) && !ONLY_READ.includes(type),
    );
    expect(missing).toEqual([]);
  }, 170_000);

  it('are closed for what is not known, and for imports', () => {
    const op = (more: object): Operation =>
      ({
        opType: 'UPD',
        actionType: ActionType.TASK_SHARED_UPDATE,
        entityType: 'TASK',
        entityId: 't',
        payload: { actionPayload: {}, entityChanges: [] },
        ...more,
      }) as unknown as Operation;
    expect(isTaskText(op({}))).toBe(true);
    expect(isTaskText(op({ actionType: '[New] thing' }))).toBe(false);
    expect(isTaskText(op({ entityType: 'NEW' }))).toBe(false);
    for (const opType of ['SYNC_IMPORT', 'BACKUP_IMPORT', 'REPAIR'])
      expect(isTaskText(op({ opType, entityType: 'ALL' }))).toBe(false);
  });
});
