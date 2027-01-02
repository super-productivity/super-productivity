import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import {
  ASSISTANT_UPDATE_PATH,
  AssistantTaskStatus,
  isAssistantTaskUpdate,
} from '../../../../../electron/shared-with-frontend/assistant-task-update.model';
import { getTaskPriority } from '../task-priority.const';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../../electron/shared-with-frontend/local-rest-api.model';
import { LocalRestApiFeatureRoutes } from '../../../core/electron/local-rest-api-feature-routes';
import {
  createErrorResponse,
  createSuccessResponse,
} from '../../../core/electron/local-rest-api-response';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { OperationCaptureService } from '../../../op-log/capture/operation-capture.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { selectMapOfAllTasksInActiveProjects } from '../store/task.selectors';
import { Task } from '../task.model';
import { TaskService } from '../task.service';
import { getWontDoChanges, isWontDoTask } from '../util/is-wont-do-task';

const getTaskStatus = (task: Task): AssistantTaskStatus => {
  if (!task.isDone) return 'open';
  return isWontDoTask(task) ? 'wont-do' : 'done';
};

const statusChanges = (task: Task, status?: AssistantTaskStatus): Partial<Task> => {
  if (!status || status === getTaskStatus(task)) return {};
  if (status === 'open') return { isDone: false };
  const now = Date.now();
  if (status === 'wont-do') return getWontDoChanges(now);
  // A rapid change from won't-do must still have a distinct completion stamp.
  return { isDone: true, doneOn: now === task.wontDoOn ? now + 1 : now };
};

@Injectable({ providedIn: 'root' })
export class LocalRestApiAssistantUpdateRoutesService implements LocalRestApiFeatureRoutes {
  private readonly _tasks = inject(Store).selectSignal(
    selectMapOfAllTasksInActiveProjects,
  );
  private readonly _taskService = inject(TaskService);
  private readonly _hydration = inject(HydrationStateService);
  private readonly _capture = inject(OperationCaptureService);
  private readonly _flush = inject(OperationWriteFlushService);

  async handle(
    request: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload | undefined> {
    if (
      request.source !== 'mcp' ||
      request.path !== ASSISTANT_UPDATE_PATH ||
      request.method !== 'POST'
    )
      return undefined;
    const input = request.body;
    if (!isAssistantTaskUpdate(input))
      return createErrorResponse(
        request.requestId,
        400,
        'INVALID_INPUT',
        'Invalid task update',
      );
    const reply = (status: string): LocalRestApiResponsePayload =>
      createSuccessResponse(request.requestId, 200, { status });
    if (this._hydration.isApplyingRemoteOps()) return reply('APP_BUSY');
    if (this._capture.hasUnrecoveredPersistFailure()) return reply('PERSIST_DEGRADED');
    const task = this._tasks().get(input.id);
    if (task?.id !== input.id)
      return createErrorResponse(
        request.requestId,
        404,
        'TASK_NOT_FOUND',
        'No active task has this id',
      );
    const changes: Partial<Task> = {
      ...(input.priority !== undefined &&
      input.priority !== getTaskPriority(task.priority)
        ? { priority: input.priority }
        : {}),
      ...statusChanges(task, input.status),
    };
    try {
      if (Object.keys(changes).length) this._taskService.update(input.id, changes, true);
      // A no-op retry may be observing an earlier call that is still being saved.
      await this._flush.flushPendingWrites();
    } catch {
      return reply('OUTCOME_UNKNOWN');
    }
    const saved = this._tasks().get(input.id);
    if (saved?.id !== input.id || this._capture.hasUnrecoveredPersistFailure())
      return reply('OUTCOME_UNKNOWN');
    return createSuccessResponse(request.requestId, 200, {
      status: 'verified',
      task: {
        id: saved.id,
        priority: getTaskPriority(saved.priority),
        status: getTaskStatus(saved),
      },
    });
  }
}
