import '@angular/compiler';
import '../../../src/app/rxjs-to-promise.polyfill';
import {
  createEnvironmentInjector,
  enableProdMode,
  EnvironmentInjector,
  ErrorHandler,
  Injector,
  PLATFORM_ID,
  provideZonelessChangeDetection,
  Type,
  ɵINJECTOR_SCOPE as INJECTOR_SCOPE,
} from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { MatDialog } from '@angular/material/dialog';
import { Router } from '@angular/router';
import { provideEffects } from '@ngrx/effects';
import { provideState, provideStore, Store } from '@ngrx/store';
import { TranslateService } from '@ngx-translate/core';
import { EMPTY, first, firstValueFrom, NEVER, of } from 'rxjs';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../electron/shared-with-frontend/local-rest-api.model';
import { DateService } from '../../../src/app/core/date/date.service';
import { DataInitStateService } from '../../../src/app/core/data-init/data-init-state.service';
import { LOCAL_REST_API_FEATURE_ROUTES } from '../../../src/app/core/electron/local-rest-api-feature-routes';
import { LocalRestApiRouterService } from '../../../src/app/core/electron/local-rest-api-router.service';
import { GlobalTrackingIntervalService } from '../../../src/app/core/global-tracking-interval/global-tracking-interval.service';
import { SnackService } from '../../../src/app/core/snack/snack.service';
import { ClientIdService } from '../../../src/app/core/util/client-id.service';
import { ArchiveModel } from '../../../src/app/features/archive/archive.model';
import {
  CONFIG_FEATURE_NAME,
  globalConfigReducer,
} from '../../../src/app/features/config/store/global-config.reducer';
import { boardsFeature } from '../../../src/app/features/boards/store/boards.reducer';
import { issueProvidersFeature } from '../../../src/app/features/issue/store/issue-provider.reducer';
import {
  menuTreeFeatureKey,
  menuTreeReducer,
} from '../../../src/app/features/menu-tree/store/menu-tree.reducer';
import {
  METRIC_FEATURE_NAME,
  metricReducer,
} from '../../../src/app/features/metric/store/metric.reducer';
import { LocalRestApiNoteRoutesService } from '../../../src/app/features/note/local-rest-api-note-routes.service';
import {
  NOTE_FEATURE_NAME,
  noteReducer,
} from '../../../src/app/features/note/store/note.reducer';
import { plannerFeature } from '../../../src/app/features/planner/store/planner.reducer';
import { ProjectEffects } from '../../../src/app/features/project/store/project.effects';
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
import { LocalRestApiTagRoutesService } from '../../../src/app/features/tag/local-rest-api-tag-routes.service';
import { TODAY_TAG } from '../../../src/app/features/tag/tag.const';
import { TagService } from '../../../src/app/features/tag/tag.service';
import { TagEffects } from '../../../src/app/features/tag/store/tag.effects';
import {
  TAG_FEATURE_NAME,
  tagReducer,
} from '../../../src/app/features/tag/store/tag.reducer';
import { LocalRestApiTaskRepeatCfgRoutesService } from '../../../src/app/features/task-repeat-cfg/local-rest-api-task-repeat-cfg-routes.service';
import { TaskRepeatCfgService } from '../../../src/app/features/task-repeat-cfg/task-repeat-cfg.service';
import { TaskRepeatCfgEffects } from '../../../src/app/features/task-repeat-cfg/store/task-repeat-cfg.effects';
import {
  TASK_REPEAT_CFG_FEATURE_NAME,
  taskRepeatCfgReducer,
} from '../../../src/app/features/task-repeat-cfg/store/task-repeat-cfg.reducer';
import { LocalRestApiTaskRoutesService } from '../../../src/app/features/tasks/local-rest-api-task-routes.service';
import { ShortSyntaxEffects } from '../../../src/app/features/tasks/store/short-syntax.effects';
import { TaskInternalEffects } from '../../../src/app/features/tasks/store/task-internal.effects';
import { TaskReminderEffects } from '../../../src/app/features/tasks/store/task-reminder.effects';
import { LocaleDatePipe } from '../../../src/app/ui/pipes/locale-date.pipe';
import { TaskRelatedModelEffects } from '../../../src/app/features/tasks/store/task-related-model.effects';
import {
  TASK_FEATURE_NAME,
  taskReducer,
} from '../../../src/app/features/tasks/store/task.reducer';
import { getDeadlineAutoPlanDecision } from '../../../src/app/features/tasks/util/get-deadline-auto-plan-fields';
import { TaskArchiveOrchestratorService } from '../../../src/app/features/tasks/task-archive-orchestrator.service';
import { TaskService } from '../../../src/app/features/tasks/task.service';
import { TaskSharedActions } from '../../../src/app/root-store/meta/task-shared.actions';
import { timeTrackingFeature } from '../../../src/app/features/time-tracking/store/time-tracking.reducer';
import { WORK_CONTEXT_FEATURE_NAME } from '../../../src/app/features/work-context/store/work-context.selectors';
import { workContextReducer } from '../../../src/app/features/work-context/store/work-context.reducer';
import {
  LAYOUT_FEATURE_NAME,
  layoutReducer,
} from '../../../src/app/core-ui/layout/store/layout.reducer';
import { ArchiveOperationHandlerEffects } from '../../../src/app/op-log/apply/archive-operation-handler.effects';
import { ArchiveOperationHandler } from '../../../src/app/op-log/apply/archive-operation-handler.service';
import { OperationApplierService } from '../../../src/app/op-log/apply/operation-applier.service';
import { StateSnapshotService } from '../../../src/app/op-log/backup/state-snapshot.service';
import { setOperationCaptureService } from '../../../src/app/op-log/capture/operation-capture.meta-reducer';
import { OperationCaptureService } from '../../../src/app/op-log/capture/operation-capture.service';
import { OperationLogEffects } from '../../../src/app/op-log/capture/operation-log.effects';
import { isAboutTasks } from '../../../src/app/op-log/encryption/task-texts.util';
import { Operation, VectorClock } from '../../../src/app/op-log/core/operation.types';
import { convertOpToAction } from '../../../src/app/op-log/apply/operation-converter.util';
import { AppStateActions } from '../../../src/app/root-store/app-state/app-state.actions';
import { normalizeStartOfNextDayConfig } from '../../../src/app/features/config/normalize-start-of-next-day-config';
import { selectConfigFeatureState } from '../../../src/app/features/config/store/global-config.reducer';
import { ArchiveStoreService } from '../../../src/app/op-log/persistence/archive-store.service';
import { OperationLogCompactionService } from '../../../src/app/op-log/persistence/operation-log-compaction.service';
import {
  calculateRemoteClockMerge,
  OperationLogStoreService,
} from '../../../src/app/op-log/persistence/operation-log-store.service';
import { SyncTriggerService } from '../../../src/app/imex/sync/sync-trigger.service';
import { SyncWrapperService } from '../../../src/app/imex/sync/sync-wrapper.service';
import { SchemaMigrationService } from '../../../src/app/op-log/persistence/schema-migration.service';
import { ImmediateUploadService } from '../../../src/app/op-log/sync/immediate-upload.service';
import { LockService } from '../../../src/app/op-log/sync/lock.service';
import { SuperSyncStatusService } from '../../../src/app/op-log/sync/super-sync-status.service';
import { VectorClockService } from '../../../src/app/op-log/sync/vector-clock.service';
import { CLIENT_ID_PROVIDER } from '../../../src/app/op-log/util/client-id.provider';
import {
  PLUGIN_METADATA_FEATURE_NAME,
  pluginMetadataReducer,
} from '../../../src/app/plugins/store/plugin-metadata.reducer';
import {
  PLUGIN_USER_DATA_FEATURE_NAME,
  pluginUserDataReducer,
} from '../../../src/app/plugins/store/plugin-user-data.reducer';
import { appStateFeature } from '../../../src/app/root-store/app-state/app-state.reducer';
import { loadAllData } from '../../../src/app/root-store/meta/load-all-data.action';
import { META_REDUCERS } from '../../../src/app/root-store/meta/meta-reducer-registry';

import type { Tool } from './account';
import type { Got } from './wire';

/**
 * The app without its screens, for one request of one account. Everything that decides what a
 * change means is the app's own code: reducers, services, effects, the routes of its local API,
 * and what is written into an operation. Replaced are only storage, locks, dialogs and timers.
 */

enableProdMode();

/** What is kept between two requests. Everything in it can be made again from the log. */
export interface SavedState {
  data: Record<string, unknown>;
  clock: VectorClock;
  importAuthor?: string;
}

interface Archive {
  archiveYoung: ArchiveModel;
  archiveOld: ArchiveModel;
}

const pick = <T extends object>(stub: object, name: string): T =>
  new Proxy(stub, {
    get: (target, key) => {
      if (key in target) return target[key as keyof typeof target];
      if (typeof key === 'symbol' || ['ngOnDestroy', 'then', 'name'].includes(key))
        return undefined;
      throw new Error(`Not available on the server: ${name}.${key}`);
    },
  }) as T;

const FEATURES: [string, unknown][] = [
  [LAYOUT_FEATURE_NAME, layoutReducer],
  [CONFIG_FEATURE_NAME, globalConfigReducer],
  [METRIC_FEATURE_NAME, metricReducer],
  [NOTE_FEATURE_NAME, noteReducer],
  [PROJECT_FEATURE_NAME, projectReducer],
  [menuTreeFeatureKey, menuTreeReducer],
  [SIMPLE_COUNTER_FEATURE_NAME, simpleCounterReducer],
  [SECTION_FEATURE_NAME, sectionReducer],
  [TAG_FEATURE_NAME, tagReducer],
  [TASK_REPEAT_CFG_FEATURE_NAME, taskRepeatCfgReducer],
  [TASK_FEATURE_NAME, taskReducer],
  [WORK_CONTEXT_FEATURE_NAME, workContextReducer],
  [PLUGIN_USER_DATA_FEATURE_NAME, pluginUserDataReducer],
  [PLUGIN_METADATA_FEATURE_NAME, pluginMetadataReducer],
  [REMINDER_FEATURE_NAME, reminderReducer],
  ...[
    appStateFeature,
    issueProvidersFeature,
    boardsFeature,
    timeTrackingFeature,
    plannerFeature,
  ].map((f): [string, unknown] => [f.name, f.reducer]),
];

/** The effects that turn one thing a person does into further changes of the data. */
const EFFECTS: Type<unknown>[] = [
  OperationLogEffects,
  ArchiveOperationHandlerEffects,
  TaskInternalEffects,
  TaskReminderEffects,
  TaskRelatedModelEffects,
  ShortSyntaxEffects,
  TagEffects,
  ProjectEffects,
  TaskRepeatCfgEffects,
];

export class AppHost {
  readonly made: Operation[] = [];
  /** What an effect threw. The app would only log it; here the request fails. */
  readonly errors: unknown[] = [];
  private _clock: VectorClock = {};
  private _importAuthor?: string;
  private _archive: Partial<Archive> = {};
  private _readArchive?: () => Promise<Partial<Archive> | undefined>;
  private _isArchiveChanged = false;
  private readonly _injector: EnvironmentInjector;

  constructor(private readonly _clientId: string) {
    const locks = new Map<string, Promise<unknown>>();
    this._injector = createEnvironmentInjector(
      [
        { provide: INJECTOR_SCOPE, useValue: 'root' },
        provideZonelessChangeDetection(),
        LocaleDatePipe,
        { provide: PLATFORM_ID, useValue: 'server' },
        { provide: DOCUMENT, useValue: document },
        {
          provide: ErrorHandler,
          useValue: { handleError: (e: unknown) => this.errors.push(e) },
        },
        provideStore(undefined, {
          metaReducers: META_REDUCERS as never,
          runtimeChecks: {
            strictStateImmutability: false,
            strictActionImmutability: false,
          },
        }),
        ...FEATURES.map(([name, reducer]) => provideState(name, reducer as never)),
        provideEffects(...EFFECTS),
        ...[
          LocalRestApiTaskRoutesService,
          LocalRestApiTaskRepeatCfgRoutesService,
          LocalRestApiNoteRoutesService,
          LocalRestApiTagRoutesService,
        ].map((useClass) => ({
          provide: LOCAL_REST_API_FEATURE_ROUTES,
          useClass,
          multi: true,
        })),
        // ------------------------------------------------ storage
        {
          provide: ArchiveStoreService,
          useValue: pick<ArchiveStoreService>(
            {
              loadArchiveYoung: async () => (await this._loadArchive()).archiveYoung,
              loadArchiveOld: async () => (await this._loadArchive()).archiveOld,
              saveArchiveYoung: (archiveYoung: ArchiveModel) =>
                this._changeArchive({ archiveYoung }),
              saveArchiveOld: (archiveOld: ArchiveModel) =>
                this._changeArchive({ archiveOld }),
              saveArchivesAtomic: (
                archiveYoung: ArchiveModel,
                archiveOld: ArchiveModel,
              ) => this._changeArchive({ archiveYoung, archiveOld }),
            },
            'archive',
          ),
        },
        {
          provide: OperationLogStoreService,
          useValue: pick<OperationLogStoreService>(
            {
              clearVectorClockCache: () => undefined,
              getCompactionCounter: async () => 0,
              appendWithVectorClockOverwrite: async (op: Operation) => {
                this._clock = op.vectorClock;
                return this.made.push(op);
              },
            },
            'log',
          ),
        },
        {
          provide: VectorClockService,
          useValue: pick({ getCurrentVectorClock: async () => this._clock }, 'clock'),
        },
        {
          provide: ClientIdService,
          useValue: pick(
            {
              getOrGenerateClientId: async () => _clientId,
              loadClientId: async () => _clientId,
            },
            'clientId',
          ),
        },
        { provide: CLIENT_ID_PROVIDER, useExisting: ClientIdService },
        {
          provide: LockService,
          useValue: pick(
            {
              request: <T>(name: string, f: () => Promise<T>): Promise<T> => {
                const run = (locks.get(name) ?? Promise.resolve()).then(f);
                locks.set(
                  name,
                  run.catch(() => undefined),
                );
                return run;
              },
            },
            'lock',
          ),
        },
        { provide: OperationLogCompactionService, useValue: pick({}, 'compaction') },
        {
          provide: ImmediateUploadService,
          useValue: pick({ trigger: () => undefined }, 'upload'),
        },
        {
          provide: SuperSyncStatusService,
          useValue: pick({ updatePendingOpsStatus: () => undefined }, 'status'),
        },
        // Effects that repair a list by watching it wait for this. They stay off: the apps do
        // that already, and a device that only comes to answer a question should not write.
        {
          provide: SyncTriggerService,
          useValue: pick(
            {
              isInitialSyncDoneSync: () => false,
              afterInitialSyncDoneAndDataLoadedInitially$: NEVER,
              afterInitialSyncDoneStrict$: NEVER,
              initialSyncGateOpen$: NEVER,
            },
            'syncTrigger',
          ),
        },
        { provide: SyncWrapperService, useValue: pick({}, 'sync') },
        // ------------------------------------------------ screens and timers
        {
          provide: GlobalTrackingIntervalService,
          useFactory: (dates: DateService) => {
            const today = dates.todayStr();
            return pick(
              {
                globalInterval$: NEVER,
                tick$: NEVER,
                minuteTick$: of(0),
                todayDateStr$: of(today),
                todayDateStr: () => today,
                clockTimestamp: () => Date.now(),
                clockMinute: () => Math.floor(Date.now() / 60000),
              },
              'interval',
            );
          },
          deps: [DateService],
        },
        {
          provide: DataInitStateService,
          useValue: { isAllDataLoadedInitially$: of(true) },
        },
        {
          provide: Router,
          useValue: pick(
            { events: NEVER, url: '/', navigate: async () => true },
            'router',
          ),
        },
        {
          provide: SnackService,
          useValue: pick({ open: () => undefined, close: () => undefined }, 'snack'),
        },
        // A question to the person: nobody is there, so it is closed without an answer.
        {
          provide: MatDialog,
          useValue: pick(
            { open: () => ({ afterClosed: () => of(undefined) }), openDialogs: [] },
            'dialog',
          ),
        },
        {
          provide: TranslateService,
          useValue: pick(
            {
              instant: (key: string) => key,
              getBrowserCultureLang: () => 'en-US',
              getBrowserLang: () => 'en',
              getCurrentLang: () => 'en',
              getFallbackLang: () => 'en',
              use: () => of({}),
              setDefaultLang: () => undefined,
              setFallbackLang: () => undefined,
              get: (key: string) => of(key),
              stream: (key: string) => of(key),
              onLangChange: EMPTY,
            },
            'translate',
          ),
        },
      ],
      Injector.NULL as EnvironmentInjector,
    );
    setOperationCaptureService(this._injector.get(OperationCaptureService));
  }

  load(
    { data, clock, importAuthor }: SavedState,
    readArchive: () => Promise<Partial<Archive> | undefined>,
  ): void {
    this._readArchive = readArchive;
    this._clock = clock;
    this._importAuthor = importAuthor;
    this._store.dispatch(loadAllData({ appDataComplete: data as never }));
    this._setDay();
  }

  /** Takes in what the server has, in its order. The same code as for a remote change in the app. */
  async apply(got: Got[]): Promise<void> {
    // What is closed and about the tasks was not seen, so its clock must not count as seen, either:
    // then the sync server refuses a change of the same entry, and nothing gets lost unnoticed.
    const seen = got.filter(({ op, isClosed }) => !isClosed || !isAboutTasks(op));
    const ops = seen.filter(({ isClosed }) => !isClosed).map(({ op }) => op);
    if (!seen.length) return;
    const migrated = this._injector.get(SchemaMigrationService).migrateOperations(ops);
    const result = await this._injector
      .get(OperationApplierService)
      .applyOperations(migrated, { skipDeferredLocalActions: true });
    if (result.failedOp)
      throw new Error(`Could not apply an operation (${result.failedOp.op.actionType})`);
    this._clock = calculateRemoteClockMerge(
      this._clock,
      seen.map(({ op }) => op),
      {
        currentClientId: this._clientId,
        storedImportAuthorId: this._importAuthor,
      },
    );
    this._setDay();
  }

  /** Does own changes again that the server refused, on top of what is new. */
  async redo(ops: Operation[]): Promise<void> {
    for (const op of ops) {
      const action = convertOpToAction(op);
      if (action.type === TaskSharedActions.moveToArchive.type) {
        // It carries the tasks themselves, so take them as they are now.
        const { tasks } = action as ReturnType<typeof TaskSharedActions.moveToArchive>;
        const now = await Promise.all(
          tasks.map((t) =>
            firstValueFrom(this.get(TaskService).getByIdWithSubTaskData$(t.id)),
          ),
        );
        await this.get(TaskArchiveOrchestratorService).moveToArchive(
          now.filter((t) => t !== undefined),
        );
        await this.settle();
        continue;
      }
      this._store.dispatch({ ...action, meta: { ...action.meta, isRemote: false } });
      await this.settle();
    }
  }

  /** The archive only if it isn't the one that `load` was given. */
  save(): { state: SavedState; archive?: Partial<Archive> } {
    const data = { ...this.get(StateSnapshotService).getStateSnapshot() } as Partial<
      ReturnType<StateSnapshotService['getStateSnapshot']>
    >;
    delete data.archiveYoung;
    delete data.archiveOld;
    return {
      state: { data, clock: this._clock, importAuthor: this._importAuthor },
      archive: this._isArchiveChanged ? this._archive : undefined,
    };
  }

  /** One request to the app's local API, as the desktop app gets it. */
  async ask(
    method: string,
    path: string,
    body?: unknown,
    query: Record<string, string> = {},
  ): Promise<LocalRestApiResponsePayload> {
    // The app's own way in is `init`, which waits for messages from the desktop window.
    const router = this._injector.get(LocalRestApiRouterService) as unknown as {
      _routeRequest(p: LocalRestApiRequestPayload): Promise<LocalRestApiResponsePayload>;
    };
    return router._routeRequest({
      requestId: 'mcp',
      method,
      path,
      body,
      query,
    } as never);
  }

  /**
   * The day's repeating tasks: every app adds them when it opens, so the assistant has to see them.
   * They are only added here if it changes one. Two devices that both add them can clash.
   */
  async run(
    tool: Pick<Tool, 'isWrite' | 'run'>,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const repeats = this.get(TaskRepeatCfgService);
    const day = this.get(DateService).getLogicalTodayDate().getTime();
    const due = await firstValueFrom(repeats.getAllUnprocessedRepeatableTasks$(day));
    const asked = tool.isWrite ? JSON.stringify(args) : '';
    const tasks = await firstValueFrom(this.get(TaskService).allTasks$);
    const before = new Set(tasks.map((t) => t.id));
    for (const cfg of due)
      if (!tool.isWrite || asked.includes(`rpt_${cfg.id}_`))
        await repeats.createRepeatableTask(cfg, day);
    // Every app also plans what has its deadline today. It does so itself, so here it's only shown.
    const today = this.get(DateService).todayStr();
    const startOfNextDayDiffMs = this.get(DateService).getStartOfNextDayDiffMs();
    const context = { today, startOfNextDayDiffMs };
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const planned = new Set(tasks.filter((t) => t.dueDay === today).map((t) => t.id));
    const ends = tool.isWrite
      ? []
      : tasks.filter((t) => {
          const parent = t.parentId ? byId.get(t.parentId) : undefined;
          return getDeadlineAutoPlanDecision(t, context, planned, parent).shouldAutoPlan;
        });
    if (ends.length) {
      // As in the app, yesterday's tasks leave the list first: it also counts for their subtasks.
      const { taskIds } = await firstValueFrom(
        this.get(TagService).getTagById$(TODAY_TAG.id),
      );
      this._store.dispatch(
        TaskSharedActions.removeTasksFromTodayTag({
          taskIds: taskIds.filter((id) => !planned.has(id)),
        }),
      );
      this._store.dispatch(
        TaskSharedActions.planDeadlineTasksForToday({
          taskIds: ends.map((t) => t.id),
          ...context,
        }),
      );
    }
    if (due.length || ends.length) await this.settle();
    const result = await tool.run(this, args);
    await this.settle();
    if (this.errors.length) throw this.errors[0];
    if (!tool.isWrite && due.length)
      for (const task of (result as { tasks?: Record<string, unknown>[] }).tasks ?? [])
        if (!before.has(String(task['id'])) && !task['isArchived'])
          task['isNotAddedYet'] = true;
    return result;
  }

  get<T>(token: Type<T>): T {
    return this._injector.get(token);
  }

  /** Until every operation is written and every change that follows from another has happened. */
  async settle(): Promise<void> {
    const capture = this._injector.get(OperationCaptureService);
    for (let quiet = 0; quiet < 2; ) {
      const before = this.made.length;
      await this._injector.get(ArchiveOperationHandler).whenLocalOperationsSettled();
      await new Promise((r) => setTimeout(r, 0));
      quiet =
        capture.getPendingCount() === 0 && this.made.length === before ? quiet + 1 : 0;
    }
  }

  destroy(): void {
    this._injector.destroy();
  }

  private get _store(): Store {
    return this._injector.get(Store);
  }

  /** When the person's day starts, and which day it is: GlobalConfigEffects does this in the app. */
  private _setDay(): void {
    const dates = this.get(DateService);
    this._store
      .select(selectConfigFeatureState)
      .pipe(first())
      .subscribe(({ misc }) => {
        const day = normalizeStartOfNextDayConfig(misc);
        dates.setStartOfNextDayDiff(day.startOfNextDayTime, day.startOfNextDay);
      });
    this._store.dispatch(
      AppStateActions.setTodayString({
        todayStr: dates.todayStr(),
        startOfNextDayDiffMs: dates.getStartOfNextDayDiffMs(),
      }),
    );
  }

  private async _loadArchive(): Promise<Partial<Archive>> {
    if (this._readArchive) {
      const read = this._readArchive;
      this._readArchive = undefined;
      this._archive = { ...(await read()), ...this._archive };
    }
    return this._archive;
  }

  private async _changeArchive(change: Partial<Archive>): Promise<void> {
    this._archive = { ...(await this._loadArchive()), ...change };
    this._isArchiveChanged = true;
  }
}
