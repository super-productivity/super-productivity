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
import { sanitizeSectionTitle } from './section.util';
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
 * The most ids that can stay where they are when `current` is brought to the
 * order of `target`: a longest run of ids both lists have in the same order.
 * Moving one task in a long list is then one op, in both directions.
 */
const getUnmovedIds = (
  current: readonly string[],
  target: readonly string[],
): Set<string> => {
  const targetIndex = new Map(target.map((id, index) => [id, index]));
  // Per id, the longest run that ends with it.
  const runs: { id: string; index: number; length: number; previous: number }[] = [];
  let best = -1;
  for (const id of current) {
    const index = targetIndex.get(id);
    if (index === undefined) {
      continue;
    }
    let previous = -1;
    runs.forEach((run, i) => {
      if (run.index < index && run.length > (runs[previous]?.length ?? 0)) {
        previous = i;
      }
    });
    runs.push({ id, index, length: (runs[previous]?.length ?? 0) + 1, previous });
    if (runs[runs.length - 1].length > (runs[best]?.length ?? 0)) {
      best = runs.length - 1;
    }
  }
  const unmoved = new Set<string>();
  for (let i = best; i >= 0; i = runs[i].previous) {
    unmoved.add(runs[i].id);
  }
  return unmoved;
};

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

    // Tasks without a section come with the new one, in the same op. The others
    // have to be moved out of theirs.
    const sectioned = new Set(
      (await this._getSections())
        .filter((section) => section.contextId === contextId)
        .flatMap((section) => section.taskIds),
    );
    const id = this._sectionService.addSection(title, contextId, contextType, {
      isExpanded,
      taskIds: taskIds.filter((taskId) => !sectioned.has(taskId)),
    });
    if (id !== null) {
      await this._setTasks(id, taskIds);
    }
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
    }

    const changes: Partial<Section> = {};
    const title =
      fields.title === undefined ? undefined : sanitizeSectionTitle(fields.title);
    if (title !== undefined && title !== section.title) {
      changes.title = title;
    }
    if (fields.isExpanded !== undefined && fields.isExpanded !== section.isExpanded) {
      changes.isExpanded = fields.isExpanded;
    }
    if (Object.keys(changes).length > 0) {
      this._sectionService.updateSection(sectionId, changes);
    }
    if (fields.taskIds) {
      await this._setTasks(sectionId, fields.taskIds);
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

  /**
   * Brings the section to `taskIds` with the ops of drag and drop, one per task
   * that has to move. Not as one `updateSection` with the whole array:
   * sync merges placements of different tasks, but of two whole arrays it keeps
   * one and drops what the other device did.
   */
  private async _setTasks(sectionId: string, taskIds: string[]): Promise<void> {
    const section = await this._getSection(sectionId);
    if (!section) {
      return;
    }
    const { contextId, contextType } = section;
    const sectionsOfContext = (await this._getSections()).filter(
      (other) => other.contextId === contextId,
    );
    const sectioned = new Set(sectionsOfContext.flatMap((other) => other.taskIds));
    const wanted = new Set(taskIds);
    const isRemoved = (taskId: string): boolean =>
      section.taskIds.includes(taskId) && !wanted.has(taskId);
    const contextTaskIds = await this._getContextTaskIds(contextId);
    // A removed task keeps its place among the tasks without a section. As in
    // the app, the anchor is one of those, so another device that moves a task
    // of a section does not get in the way. Last one first, because all tasks
    // between two such anchors go directly behind the same one.
    let anchor: string | null = null;
    const removals: { taskId: string; anchor: string | null }[] = [];
    for (const taskId of contextTaskIds) {
      if (isRemoved(taskId)) {
        removals.push({ taskId, anchor });
      } else if (!sectioned.has(taskId)) {
        anchor = taskId;
      }
    }
    for (const removal of removals.reverse()) {
      this._sectionService.removeTaskFromSection(
        sectionId,
        removal.taskId,
        contextId,
        contextType,
        removal.anchor,
      );
    }

    const unmoved = getUnmovedIds(section.taskIds, taskIds);
    taskIds.forEach((taskId, index) => {
      const sourceIds: (string | null)[] = sectionsOfContext
        .filter((other) => other.id !== sectionId && other.taskIds.includes(taskId))
        .map((other) => other.id);
      if (!sourceIds.length && !unmoved.has(taskId)) {
        sourceIds.push(null);
      }
      // More than one only after two devices sectioned the task at the same time.
      for (const sourceId of sourceIds) {
        this._sectionService.addTaskToSection(
          sectionId,
          taskId,
          taskIds[index - 1] ?? null,
          sourceId,
        );
      }
    });
  }

  /** The tasks the context shows, in order. A project's backlog has no sections. */
  private async _getContextTaskIds(contextId: string): Promise<string[]> {
    return contextId === TODAY_TAG.id
      ? firstValueFrom(this._store.select(selectTodayTaskIds))
      : (this._projectService.list().find((project) => project.id === contextId)
          ?.taskIds ?? []);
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
    const contextTaskIds = new Set(await this._getContextTaskIds(contextId));
    // Today also lists a subtask whose parent is not in Today, but like in the
    // app only main tasks go into sections (#9376).
    const tasks = await firstValueFrom(this._taskService.allTasks$);
    const subTaskIds = new Set(tasks.filter((t) => t.parentId).map((t) => t.id));
    const invalidTaskIds = taskIds.filter(
      (id) => !contextTaskIds.has(id) || subTaskIds.has(id),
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

  /**
   * The sections of Today and of unarchived projects, with the tasks the app
   * shows in them. A section can hold more, e.g. a task that went to the
   * backlog. Those ids stay out of the answers and out of the actions:
   * `removeTaskFromSection` would put them into the project's task list.
   */
  private async _getSections(): Promise<Section[]> {
    const taskIdsByContext = new Map<string, Set<string>>();
    for (const { id, isArchived } of this._projectService.list()) {
      if (!isArchived) {
        taskIdsByContext.set(id, new Set(await this._getContextTaskIds(id)));
      }
    }
    taskIdsByContext.set(
      TODAY_TAG.id,
      new Set(await this._getContextTaskIds(TODAY_TAG.id)),
    );
    const sections = await firstValueFrom(this._store.select(selectAllSections));
    return sections.flatMap((section) => {
      const shown = taskIdsByContext.get(section.contextId);
      return shown
        ? {
            ...section,
            isExpanded: section.isExpanded ?? true,
            taskIds: section.taskIds.filter((taskId) => shown.has(taskId)),
          }
        : [];
    });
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
