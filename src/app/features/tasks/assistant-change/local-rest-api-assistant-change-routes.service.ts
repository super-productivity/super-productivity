import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../../electron/shared-with-frontend/local-rest-api.model';
import {
  ASSISTANT_CHANGE_PATH,
  ASSISTANT_OVERDUE_PATH,
} from '../../../../../electron/shared-with-frontend/assistant-access.model';
import { LocalRestApiFeatureRoutes } from '../../../core/electron/local-rest-api-feature-routes';
import {
  createErrorResponse,
  createSuccessResponse,
} from '../../../core/electron/local-rest-api-response';
import { selectUndoneOverdue } from '../store/task.selectors';
import { parseAssistantChange } from './assistant-change.model';
import { AssistantChangeService } from './assistant-change.service';

/**
 * The assistant (MCP) routes for changing a task and listing overdue ones. Only the
 * main process can mark a request `source: 'mcp'`; over plain REST they don't exist.
 */
@Injectable({ providedIn: 'root' })
export class LocalRestApiAssistantChangeRoutesService implements LocalRestApiFeatureRoutes {
  private readonly _assistantChange = inject(AssistantChangeService);
  private readonly _overdue = inject(Store).selectSignal(selectUndoneOverdue);

  async handle({
    source,
    method,
    path,
    requestId,
    body,
  }: LocalRestApiRequestPayload): Promise<LocalRestApiResponsePayload | undefined> {
    if (source !== 'mcp') {
      return undefined;
    }
    if (method === 'GET' && path === ASSISTANT_OVERDUE_PATH) {
      return createSuccessResponse(requestId, 200, this._overdue());
    }
    if (method !== 'POST' || path !== ASSISTANT_CHANGE_PATH) {
      return undefined;
    }
    const change = parseAssistantChange(body);
    return change
      ? createSuccessResponse(requestId, 200, await this._assistantChange.change(change))
      : createErrorResponse(requestId, 400, 'INVALID_INPUT', 'Invalid change');
  }
}
