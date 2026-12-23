import { Injectable, inject } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import typia from 'typia';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';
import { parseLocalRestApiBody } from '../../core/electron/local-rest-api-body';
import { LocalRestApiFeatureRoutes } from '../../core/electron/local-rest-api-feature-routes';
import {
  createErrorResponse,
  createSuccessResponse,
} from '../../core/electron/local-rest-api-response';
import { ProjectService } from '../project/project.service';
import { TODAY_TAG } from '../tag/tag.const';
import { TaskService } from '../tasks/task.service';
import { WorkContextType } from '../work-context/work-context.model';
import { selectTodayTaskIds } from '../work-context/store/work-context.selectors';
import { Section } from './section.model';
import { SectionService } from './section.service';
import { selectAllSections } from './store/section.selectors';

interface CreateSectionFields {
  title: string;
  contextId?: string;
  isExpanded?: boolean;
  taskIds?: string[];
}

interface UpdateSectionFields {
  title?: string;
  isExpanded?: boolean;
  taskIds?: string[];
  afterSectionId?: string | null;
}

const CREATE_KEYS: ReadonlySet<string> = new Set([
  'title',
  'contextId',
  'isExpanded',
  'taskIds',
]);
const UPDATE_KEYS: ReadonlySet<string> = new Set([
  'title',
  'isExpanded',
  'taskIds',
  'afterSectionId',
]);

/**
 * Local REST API routes under `/sections`: group and order the tasks of Today
 * or of a project. Like the app, no other context has sections.
 */
@Injectable()
export class LocalRestApiSectionRoutesService implements LocalRestApiFeatureRoutes {
  private readonly _store = inject(Store);
  private readonly _sectionService = inject(SectionService);
  private readonly _projectService = inject(ProjectService);
  private readonly _taskService = inject(TaskService);

  async handle(
    request: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload | undefined> {
    const { method, requestId, query, body } = request;
    const segments = request.path.split('/').filter(Boolean);
    if (segments[0] !== 'sections') {
      return undefined;
    }

    if (segments.length === 1) {
      if (method === 'GET') {
        return this._handleList(requestId, query);
      }
      if (method === 'POST') {
        return this._handleCreate(requestId, body);
      }
      return undefined;
    }

    if (segments.length === 2) {
      if (method === 'PATCH') {
        return this._handleUpdate(requestId, segments[1], body);
      }
      if (method === 'DELETE') {
        return this._handleDelete(requestId, segments[1]);
      }
    }

    return undefined;
  }

  private async _handleList(
    requestId: string,
    query: Record<string, string | string[]>,
  ): Promise<LocalRestApiResponsePayload> {
    const contextId = Array.isArray(query.contextId)
      ? query.contextId[0]
      : query.contextId;
    const sections = await this._getSections();
    return createSuccessResponse(
      requestId,
      200,
      contextId ? sections.filter((s) => s.contextId === contextId) : sections,
    );
  }

  private async _handleCreate(
    requestId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    const parsed = parseLocalRestApiBody(
      requestId,
      body,
      CREATE_KEYS,
      (b) => typia.validate<CreateSectionFields>(b),
      'section',
    );
    if (!parsed.ok) {
      return parsed.response;
    }
    const {
      title,
      contextId = TODAY_TAG.id,
      isExpanded = true,
      taskIds = [],
    } = parsed.value;

    if (!title.trim()) {
      return this._invalid(requestId, 'title must be a non-empty string');
    }
    const contextType =
      contextId === TODAY_TAG.id ? WorkContextType.TAG : WorkContextType.PROJECT;
    if (contextType === WorkContextType.PROJECT && !this._projectExists(contextId)) {
      return createErrorResponse(
        requestId,
        404,
        'PROJECT_NOT_FOUND',
        'Project not found or archived',
      );
    }
    const taskError = await this._validateTaskIds(requestId, contextId, taskIds);
    if (taskError) {
      return taskError;
    }

    await this._takeFromOtherSections(contextId, taskIds);
    const id = this._sectionService.addSection(title, contextId, contextType, {
      isExpanded,
      taskIds,
    });
    return createSuccessResponse(
      requestId,
      201,
      id === null ? undefined : await this._getSection(id),
    );
  }

  private async _handleUpdate(
    requestId: string,
    sectionId: string,
    body: unknown,
  ): Promise<LocalRestApiResponsePayload> {
    const parsed = parseLocalRestApiBody(
      requestId,
      body,
      UPDATE_KEYS,
      (b) => typia.validate<UpdateSectionFields>(b),
      'section',
    );
    if (!parsed.ok) {
      return parsed.response;
    }
    const { afterSectionId, ...fields } = parsed.value;

    const section = await this._getSection(sectionId);
    if (!section) {
      return this._sectionNotFound(requestId);
    }

    if (afterSectionId !== undefined) {
      // The order of sections is its own op, so it goes on its own request.
      if (Object.keys(fields).length > 0) {
        return this._invalid(requestId, 'Change afterSectionId on its own request');
      }
      return this._handleMove(requestId, section, afterSectionId);
    }

    if (fields.title !== undefined && !fields.title.trim()) {
      return this._invalid(requestId, 'title must be a non-empty string');
    }
    if (fields.taskIds) {
      const taskError = await this._validateTaskIds(
        requestId,
        section.contextId,
        fields.taskIds,
      );
      if (taskError) {
        return taskError;
      }
      await this._takeFromOtherSections(section.contextId, fields.taskIds, sectionId);
    }

    const changes: Partial<Section> = {};
    if (fields.title !== undefined && fields.title.trim() !== section.title) {
      changes.title = fields.title;
    }
    if (
      fields.isExpanded !== undefined &&
      fields.isExpanded !== (section.isExpanded ?? true)
    ) {
      changes.isExpanded = fields.isExpanded;
    }
    if (fields.taskIds && !this._isSameOrder(fields.taskIds, section.taskIds)) {
      changes.taskIds = fields.taskIds;
    }
    if (Object.keys(changes).length > 0) {
      this._sectionService.updateSection(sectionId, changes);
    }
    return createSuccessResponse(requestId, 200, await this._getSection(sectionId));
  }

  private async _handleMove(
    requestId: string,
    section: Section,
    afterSectionId: string | null,
  ): Promise<LocalRestApiResponsePayload> {
    const ids = (await this._getSections())
      .filter((s) => s.contextId === section.contextId)
      .map((s) => s.id);
    if (
      afterSectionId !== null &&
      (afterSectionId === section.id || !ids.includes(afterSectionId))
    ) {
      return this._invalid(
        requestId,
        'afterSectionId must be another section of the same context, or null for the first place',
      );
    }
    const next = ids.filter((id) => id !== section.id);
    next.splice(
      afterSectionId === null ? 0 : next.indexOf(afterSectionId) + 1,
      0,
      section.id,
    );
    if (!this._isSameOrder(next, ids)) {
      this._sectionService.updateSectionOrder(section.contextId, next);
    }
    return createSuccessResponse(requestId, 200, await this._getSection(section.id));
  }

  private async _handleDelete(
    requestId: string,
    sectionId: string,
  ): Promise<LocalRestApiResponsePayload> {
    if (!(await this._getSection(sectionId))) {
      return this._sectionNotFound(requestId);
    }
    this._sectionService.deleteSection(sectionId);
    return createSuccessResponse(requestId, 200, { deleted: true, id: sectionId });
  }

  /** A task is in at most one section of a context, as with drag and drop. */
  private async _takeFromOtherSections(
    contextId: string,
    taskIds: string[],
    exceptSectionId?: string,
  ): Promise<void> {
    const taken = new Set(taskIds);
    for (const section of await this._getSections()) {
      if (section.contextId !== contextId || section.id === exceptSectionId) {
        continue;
      }
      const rest = section.taskIds.filter((id) => !taken.has(id));
      if (rest.length !== section.taskIds.length) {
        this._sectionService.updateSection(section.id, { taskIds: rest });
      }
    }
  }

  private async _validateTaskIds(
    requestId: string,
    contextId: string,
    taskIds: string[],
  ): Promise<LocalRestApiResponsePayload | undefined> {
    if (new Set(taskIds).size !== taskIds.length) {
      return this._invalid(requestId, 'taskIds must not contain duplicates');
    }
    if (!taskIds.length) {
      return undefined;
    }
    const tasks = await firstValueFrom(this._taskService.allTasks$);
    const mainTaskIds = new Set(
      tasks
        .filter(
          (task) =>
            !task.parentId &&
            (contextId === TODAY_TAG.id || task.projectId === contextId),
        )
        .map((task) => task.id),
    );
    const todayTaskIds =
      contextId === TODAY_TAG.id
        ? new Set(await firstValueFrom(this._store.select(selectTodayTaskIds)))
        : undefined;
    const invalidTaskIds = taskIds.filter(
      (id) => !mainTaskIds.has(id) || (todayTaskIds && !todayTaskIds.has(id)),
    );
    return invalidTaskIds.length
      ? this._invalid(
          requestId,
          'taskIds must be main tasks that are in the context of the section',
          { taskIds: invalidTaskIds },
        )
      : undefined;
  }

  private _isSameOrder(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((id, i) => id === b[i]);
  }

  private _getSections(): Promise<Section[]> {
    return firstValueFrom(this._store.select(selectAllSections));
  }

  /** By id equality over the list, so ids like `__proto__` find nothing. */
  private async _getSection(sectionId: string): Promise<Section | undefined> {
    return (await this._getSections()).find((section) => section.id === sectionId);
  }

  private _projectExists(projectId: string): boolean {
    return this._projectService
      .list()
      .some((project) => project.id === projectId && !project.isArchived);
  }

  private _sectionNotFound(requestId: string): LocalRestApiResponsePayload {
    return createErrorResponse(requestId, 404, 'SECTION_NOT_FOUND', 'Section not found');
  }

  private _invalid(
    requestId: string,
    message: string,
    details?: unknown,
  ): LocalRestApiResponsePayload {
    return createErrorResponse(requestId, 400, 'INVALID_INPUT', message, details);
  }
}
