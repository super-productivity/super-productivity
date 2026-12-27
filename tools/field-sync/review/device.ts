/* eslint-disable -- a stand-in for the app in Node, kept as the reviewer wrote it */
import '@angular/compiler';
import {
  createEnvironmentInjector,
  EnvironmentInjector,
  ɵINJECTOR_SCOPE as INJECTOR_SCOPE,
  ɵChangeDetectionScheduler as ChangeDetectionScheduler,
} from '@angular/core';
import { Action, provideStore, Store } from '@ngrx/store';
import { first } from 'rxjs/operators';
import { boardsFeature } from '../../../src/app/features/boards/store/boards.reducer';
import {
  CONFIG_FEATURE_NAME,
  globalConfigReducer,
} from '../../../src/app/features/config/store/global-config.reducer';
import { issueProvidersFeature } from '../../../src/app/features/issue/store/issue-provider.reducer';
import {
  menuTreeFeatureKey,
  menuTreeReducer,
} from '../../../src/app/features/menu-tree/store/menu-tree.reducer';
import {
  METRIC_FEATURE_NAME,
  metricReducer,
} from '../../../src/app/features/metric/store/metric.reducer';
import {
  NOTE_FEATURE_NAME,
  noteReducer,
} from '../../../src/app/features/note/store/note.reducer';
import { plannerFeature } from '../../../src/app/features/planner/store/planner.reducer';
import {
  PROJECT_FEATURE_NAME,
  projectReducer,
} from '../../../src/app/features/project/store/project.reducer';
import {
  REMINDER_FEATURE_NAME,
  reminderReducer,
} from '../../../src/app/features/reminder/store/reminder.reducer';
import {
  SECTION_FEATURE_NAME,
  sectionReducer,
} from '../../../src/app/features/section/store/section.reducer';
import {
  SIMPLE_COUNTER_FEATURE_NAME,
  simpleCounterReducer,
} from '../../../src/app/features/simple-counter/store/simple-counter.reducer';
import {
  TAG_FEATURE_NAME,
  tagReducer,
} from '../../../src/app/features/tag/store/tag.reducer';
import {
  TASK_REPEAT_CFG_FEATURE_NAME,
  taskRepeatCfgReducer,
} from '../../../src/app/features/task-repeat-cfg/store/task-repeat-cfg.reducer';
import {
  TASK_FEATURE_NAME,
  taskReducer,
} from '../../../src/app/features/tasks/store/task.reducer';
import { timeTrackingFeature } from '../../../src/app/features/time-tracking/store/time-tracking.reducer';
import { WORK_CONTEXT_FEATURE_NAME } from '../../../src/app/features/work-context/store/work-context.selectors';
import { workContextReducer } from '../../../src/app/features/work-context/store/work-context.reducer';
import {
  PLUGIN_METADATA_FEATURE_NAME,
  pluginMetadataReducer,
} from '../../../src/app/plugins/store/plugin-metadata.reducer';
import {
  PLUGIN_USER_DATA_FEATURE_NAME,
  pluginUserDataReducer,
} from '../../../src/app/plugins/store/plugin-user-data.reducer';
import { AppStateActions } from '../../../src/app/root-store/app-state/app-state.actions';
import { appStateFeature } from '../../../src/app/root-store/app-state/app-state.reducer';
import { META_REDUCERS } from '../../../src/app/root-store/meta/meta-reducer-registry';
import { ArchiveDbAdapter } from '../../../src/app/core/persistence/archive-db-adapter.service';
import {
  ArchiveOperationHandler,
  isArchiveAffectingAction,
} from '../../../src/app/op-log/apply/archive-operation-handler.service';
import { HydrationStateService } from '../../../src/app/op-log/apply/hydration-state.service';
import { LockService } from '../../../src/app/op-log/sync/lock.service';
import { RecentlyDeletedService } from '../../../src/app/features/tasks/recently-deleted/recently-deleted.service';
import { ArchiveService } from '../../../src/app/features/archive/archive.service';
import { TaskArchiveService } from '../../../src/app/features/archive/task-archive.service';
import { TimeTrackingService } from '../../../src/app/features/time-tracking/time-tracking.service';
import { ArchiveCompressionService } from '../../../src/app/features/archive/archive-compression.service';
import { DateService } from '../../../src/app/core/date/date.service';
import { FieldSyncEngineService } from '../../../src/app/field-sync/field-sync-engine.service';
import { fieldSyncMetaReducer } from '../../../src/app/field-sync/field-sync-state';
import { FieldSyncOpLogSyncService } from '../../../src/app/field-sync/field-sync-op-log-sync.service';
import { TaskSharedActions } from '../../../src/app/root-store/meta/task-shared.actions';
import * as taskActions from '../../../src/app/features/tasks/store/task.actions';
import * as projectActions from '../../../src/app/features/project/store/project.actions';
import * as tagActions from '../../../src/app/features/tag/store/tag.actions';
import * as sectionActions from '../../../src/app/features/section/store/section.actions';
import * as noteActions from '../../../src/app/features/note/store/note.actions';
import * as counterActions from '../../../src/app/features/simple-counter/store/simple-counter.actions';
import * as repeatActions from '../../../src/app/features/task-repeat-cfg/store/task-repeat-cfg.actions';
import * as metricActions from '../../../src/app/features/metric/store/metric.actions';
import * as configActions from '../../../src/app/features/config/store/global-config.actions';
import * as contextActions from '../../../src/app/features/work-context/store/work-context-meta.actions';
import { PlannerActions } from '../../../src/app/features/planner/store/planner.actions';
import { TimeTrackingActions } from '../../../src/app/features/time-tracking/store/time-tracking.actions';
import { BoardsActions } from '../../../src/app/features/boards/store/boards.actions';
import { IssueProviderActions } from '../../../src/app/features/issue/store/issue-provider.actions';
import * as menuTreeActions from '../../../src/app/features/menu-tree/store/menu-tree.actions';
import { DEFAULT_TASK } from '../../../src/app/features/tasks/task.model';
import { DEFAULT_PROJECT } from '../../../src/app/features/project/project.const';
import { DEFAULT_TAG } from '../../../src/app/features/tag/tag.const';
import { DEFAULT_TASK_REPEAT_CFG } from '../../../src/app/features/task-repeat-cfg/task-repeat-cfg.model';
import { loadAllData } from '../../../src/app/root-store/meta/load-all-data.action';
import { getLastDeletePayload } from '../../../src/app/root-store/meta/undo-task-delete.meta-reducer';
import {
  syncTimeSpent,
  syncTimeTracking,
  updateWorkContextData,
} from '../../../src/app/features/time-tracking/store/time-tracking.actions';
import { getSimpleCounterStreakDuration } from '../../../src/app/features/simple-counter/get-simple-counter-streak-duration';
import * as archiveActions from '../../../src/app/features/archive/store/archive.actions';
import {
  flattenTasks,
  selectTasksWithSubTasksByIds,
} from '../../../src/app/features/tasks/store/task.selectors';
import * as automatic from '../../../src/app/util/automatic-action';
import { setOperationCaptureService } from '../../../src/app/op-log/capture/operation-capture.meta-reducer';
import { getDbDateStr } from '../../../src/app/util/get-db-date-str';

export const A = {
  ...TaskSharedActions,
  task: taskActions,
  project: projectActions,
  tag: tagActions,
  section: sectionActions,
  note: noteActions,
  counter: counterActions,
  repeat: repeatActions,
  metric: metricActions,
  config: configActions,
  context: contextActions,
  planner: PlannerActions,
  tt: TimeTrackingActions,
  ttSync: syncTimeSpent,
  ttSessions: syncTimeTracking,
  ttUpdate: updateWorkContextData,
  archive: archiveActions,
  boards: BoardsActions,
  provider: IssueProviderActions,
  menu: menuTreeActions,
  loadAllData,
  appState: AppStateActions,
  automatic,
};
export const D = {
  task: DEFAULT_TASK,
  project: DEFAULT_PROJECT,
  tag: DEFAULT_TAG,
  repeat: DEFAULT_TASK_REPEAT_CFG,
  day: getDbDateStr,
};

const reducers = {
  [appStateFeature.name]: appStateFeature.reducer,
  [CONFIG_FEATURE_NAME]: globalConfigReducer,
  [issueProvidersFeature.name]: issueProvidersFeature.reducer,
  [METRIC_FEATURE_NAME]: metricReducer,
  [NOTE_FEATURE_NAME]: noteReducer,
  [PROJECT_FEATURE_NAME]: projectReducer,
  [menuTreeFeatureKey]: menuTreeReducer,
  [SIMPLE_COUNTER_FEATURE_NAME]: simpleCounterReducer,
  [SECTION_FEATURE_NAME]: sectionReducer,
  [TAG_FEATURE_NAME]: tagReducer,
  [TASK_REPEAT_CFG_FEATURE_NAME]: taskRepeatCfgReducer,
  [TASK_FEATURE_NAME]: taskReducer,
  [WORK_CONTEXT_FEATURE_NAME]: workContextReducer,
  [boardsFeature.name]: boardsFeature.reducer,
  [timeTrackingFeature.name]: timeTrackingFeature.reducer,
  [plannerFeature.name]: plannerFeature.reducer,
  [PLUGIN_USER_DATA_FEATURE_NAME]: pluginUserDataReducer,
  [PLUGIN_METADATA_FEATURE_NAME]: pluginMetadataReducer,
  [REMINDER_FEATURE_NAME]: reminderReducer,
};

/** The app's own archive, on "disk": survives a restart of the device. */
export class ArchiveDisk {
  young: any;
  old: any;
  writes = 0;
}

export interface DeviceOptions {
  disk: ArchiveDisk;
  hasMeaningful?: () => boolean;
  localStorage?: Record<string, string>;
}

export const createDevice = async (o: DeviceOptions) => {
  const { disk } = o;
  const clone = (x: any): any => (x === undefined ? undefined : structuredClone(x));
  const archiveDb = {
    loadArchiveYoung: async () => clone(disk.young),
    loadArchiveOld: async () => clone(disk.old),
    saveArchiveYoung: async (d: any) => {
      disk.writes++;
      disk.young = clone(d);
    },
    saveArchiveOld: async (d: any) => {
      disk.writes++;
      disk.old = clone(d);
    },
    saveArchivesAtomic: async (y: any, a: any) => {
      disk.writes++;
      disk.young = clone(y);
      disk.old = clone(a);
    },
  };
  const trash: any[] = [];
  const injector: EnvironmentInjector = createEnvironmentInjector(
    [
      { provide: INJECTOR_SCOPE, useValue: 'root' },
      {
        provide: ChangeDetectionScheduler,
        useValue: { notify: () => undefined, runningTick: false },
      },
      provideStore(reducers as any, {
        metaReducers: [fieldSyncMetaReducer, ...META_REDUCERS] as any,
        runtimeChecks: {
          strictStateImmutability: false,
          strictActionImmutability: false,
        },
      }),
      { provide: ArchiveDbAdapter, useValue: archiveDb },
      {
        provide: RecentlyDeletedService,
        useValue: {
          recordAction: async (a: any, at: number) => void trash.push([a, at]),
        },
      },
    ],
    null as unknown as EnvironmentInjector,
  );
  setOperationCaptureService({
    incrementPending: () => undefined,
    enqueue: () => undefined,
    capture: () => undefined,
  } as any);
  const store = injector.get(Store);
  const engine = injector.get(FieldSyncEngineService) as any;
  const handler = injector.get(ArchiveOperationHandler);
  const errors: unknown[] = [];
  const state = (): any => {
    let s: any;
    store.pipe(first()).subscribe((x) => (s = x));
    return s;
  };
  const real = store.dispatch.bind(store);
  const dispatch = (action: Action): void => {
    real(action);
    if (isArchiveAffectingAction(action) && !(action as any).meta?.isRemote)
      void handler.enqueueLocalOperation(action as any).catch((e) => errors.push(e));
  };
  (store as any).dispatch = dispatch;
  const today = getDbDateStr();
  real(AppStateActions.setTodayString({ todayStr: today, startOfNextDayDiffMs: 0 }));

  const withSubTasks = (ids: string[]): any[] => {
    const { entities } = state()[TASK_FEATURE_NAME];
    return ids.map((id) => ({
      ...entities[id],
      subTasks: entities[id].subTaskIds.map((s: string) => entities[s]),
    }));
  };
  return {
    injector,
    store,
    engine,
    handler,
    dispatch,
    state,
    trash,
    errors,
    today,
    disk,
    archive: injector.get(ArchiveService),
    taskArchive: injector.get(TaskArchiveService),
    hydration: injector.get(HydrationStateService),
    locks: injector.get(LockService),
    dates: injector.get(DateService),
    withSubTasks,
    lastDelete: getLastDeletePayload,
    streak: getSimpleCounterStreakDuration,
    /** As TaskArchiveOrchestratorService does it. */
    moveToArchive: async (ids: string[]) => {
      const tasks = withSubTasks(ids);
      await injector.get(ArchiveService).moveTasksToArchiveAndFlushArchiveIfDue(tasks);
      dispatch(TaskSharedActions.moveToArchive({ tasks }));
    },
    /** The real `_exchange` and what is around it, on stubs for what it shows. */
    syncService: (extra: Record<string, unknown> = {}): any =>
      Object.assign(Object.create(FieldSyncOpLogSyncService.prototype), {
        _engine: engine,
        _clientId: {
          getOrGenerateClientId: async () => 'client-' + engine._rows.store.clock.device,
        },
        _download: {
          noteUnreadable: () => undefined,
          clearUndecryptableRemoteOps: () => undefined,
        },
        _status: {
          updatePendingOpsStatus: () => undefined,
          markRemoteChecked: () => undefined,
        },
        _localState: { hasMeaningfulStoreData: async () => o.hasMeaningful?.() ?? true },
        _banners: { open: () => undefined },
        _translate: { instant: (k: string) => k },
        _snapshot: { getStateSnapshotAsync: async () => ({}) },
        _recoveryBanner: { showIfShrunk: () => undefined },
        _backup: () => ({
          captureRecoveryPointIfMeaningful: async () => null,
          captureImportBackup: async () => null,
        }),
        _sentBefore: 0,
        ...extra,
      }),
  };
};
export type Device = Awaited<ReturnType<typeof createDevice>>;
