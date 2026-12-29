import { Injector } from '@angular/core';
import { Action, Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { LocalRestApiRouterService } from '../../core/electron/local-rest-api-router.service';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { BoardsActions } from '../../features/boards/store/boards.actions';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { IssueProviderActions } from '../../features/issue/store/issue-provider.actions';
import { IssueService } from '../../features/issue/issue.service';
import { MenuTreeService } from '../../features/menu-tree/menu-tree.service';
import { MetricService } from '../../features/metric/metric.service';
import { NoteService } from '../../features/note/note.service';
import { PlannerActions } from '../../features/planner/store/planner.actions';
import { ProjectService } from '../../features/project/project.service';
import { archiveProject } from '../../features/project/store/project.actions';
import { SectionService } from '../../features/section/section.service';
import { SimpleCounterService } from '../../features/simple-counter/simple-counter.service';
import { TagService } from '../../features/tag/tag.service';
import { TaskRepeatCfgService } from '../../features/task-repeat-cfg/task-repeat-cfg.service';
import { moveSubTask } from '../../features/tasks/store/task.actions';
import { TaskArchiveOrchestratorService } from '../../features/tasks/task-archive-orchestrator.service';
import { compressArchive } from '../../features/archive/store/archive.actions';
import { SuperSyncRestoreService } from '../../imex/sync/super-sync-restore.service';
import { TaskArchiveService } from '../../features/archive/task-archive.service';
import { TaskAttachmentService } from '../../features/tasks/task-attachment/task-attachment.service';
import { TaskDuplicateService } from '../../features/tasks/task-duplicate.service';
import { TaskPromotionService } from '../../features/tasks/task-promotion.service';
import { TaskSchedulingService } from '../../features/tasks/task-scheduling.service';
import { TaskService } from '../../features/tasks/task.service';
import { WorkContextService } from '../../features/work-context/work-context.service';
import { BackupService } from '../../op-log/backup/backup.service';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import { SyncConfigService } from '../../imex/sync/sync-config.service';
import { SuperSyncEncryptionToggleService } from '../../imex/sync/supersync-encryption-toggle.service';
import { EncryptionPasswordChangeService } from '../../imex/sync/encryption-password-change.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { getLastDeletePayload } from '../../root-store/meta/undo-task-delete.meta-reducer';

/**
 * What the referee's days (`tools/referee`) need of the app: its own services and
 * actions, and nothing that knows a sync engine. Copied into the bench folder of every way
 * before it is built, so all of them are driven by the same code.
 */
const SERVICES = {
  api: LocalRestApiRouterService,
  archive: TaskArchiveOrchestratorService,
  archiveStore: TaskArchiveService,
  attachment: TaskAttachmentService,
  backup: BackupService,
  config: GlobalConfigService,
  context: WorkContextService,
  counter: SimpleCounterService,
  encryption: SuperSyncEncryptionToggleService,
  password: EncryptionPasswordChangeService,
  syncConfig: SyncConfigService,
  duplicate: TaskDuplicateService,
  flush: OperationWriteFlushService,
  interval: GlobalTrackingIntervalService,
  issue: IssueService,
  menu: MenuTreeService,
  metric: MetricService,
  note: NoteService,
  project: ProjectService,
  promotion: TaskPromotionService,
  repeat: TaskRepeatCfgService,
  restore: SuperSyncRestoreService,
  scheduling: TaskSchedulingService,
  section: SectionService,
  snapshot: StateSnapshotService,
  tag: TagService,
  task: TaskService,
} as const;

export class Referee {
  readonly actions = {
    ...TaskSharedActions,
    ...PlannerActions,
    ...BoardsActions,
    ...IssueProviderActions,
    archiveProject,
    compressArchive,
    moveSubTask,
  };
  readonly lastDeleted = getLastDeletePayload;

  constructor(private readonly _injector: Injector) {}

  get(name: keyof typeof SERVICES): unknown {
    return this._injector.get(SERVICES[name] as never);
  }

  dispatch(action: Action): void {
    this._injector.get(Store).dispatch(action);
  }

  state(): Promise<unknown> {
    return firstValueFrom(this._injector.get(Store));
  }
}
