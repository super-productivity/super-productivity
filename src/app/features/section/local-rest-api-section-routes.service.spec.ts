import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Action, Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';
import { map } from 'rxjs/operators';
import { LocalRestApiSectionRoutesService } from './local-rest-api-section-routes.service';
import { Section, SectionState } from './section.model';
import {
  addSection,
  addTaskToSection,
  removeTaskFromSection,
  updateSection,
} from './store/section.actions';
import {
  adapter,
  initialSectionState,
  sectionReducer,
  selectAll,
} from './store/section.reducer';
import { ProjectService } from '../project/project.service';
import { Project } from '../project/project.model';
import { TaskService } from '../tasks/task.service';
import { WorkContextType } from '../work-context/work-context.model';
import { selectTodayTaskIds } from '../work-context/store/work-context.selectors';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';

describe('LocalRestApiSectionRoutesService', () => {
  let service: LocalRestApiSectionRoutesService;
  // The real SectionService and reducer, so the specs see what a request ends in.
  let sections$: BehaviorSubject<SectionState>;
  let actions: Action[];

  const createSection = (id: string, overrides: Partial<Section> = {}): Section => ({
    id,
    contextId: 'TODAY',
    contextType: WorkContextType.TAG,
    title: `Section ${id}`,
    isExpanded: true,
    taskIds: [],
    ...overrides,
  });

  const request = (
    method: string,
    path: string,
    body?: unknown,
    query: Record<string, string> = {},
  ): LocalRestApiRequestPayload => ({
    requestId: 'test-request-id',
    method,
    path,
    query,
    body,
  });

  const handle = async (
    req: LocalRestApiRequestPayload,
  ): Promise<LocalRestApiResponsePayload> => {
    const response = await service.handle(req);
    if (!response) {
      throw new Error(`Route not handled: ${req.method} ${req.path}`);
    }
    return response;
  };

  const errorCode = (response: LocalRestApiResponsePayload): string | undefined =>
    response.body.ok ? undefined : response.body.error.code;

  const data = <T>(response: LocalRestApiResponsePayload): T => {
    if (!response.body.ok) {
      throw new Error(`Expected success, got ${response.body.error.code}`);
    }
    return response.body.data as T;
  };

  const taskIdsBySection = (): Record<string, string[]> =>
    Object.fromEntries(selectAll(sections$.value).map((s) => [s.id, s.taskIds]));

  const actionTypes = (): string[] => actions.map((action) => action.type);

  beforeEach(() => {
    actions = [];
    sections$ = new BehaviorSubject(
      adapter.setAll(
        [
          createSection('s1', { taskIds: ['t1', 't2'] }),
          createSection('s2', { taskIds: ['t3'] }),
          createSection('p', {
            contextId: 'p1',
            contextType: WorkContextType.PROJECT,
            taskIds: ['t1'],
          }),
        ],
        initialSectionState,
      ),
    );

    TestBed.configureTestingModule({
      providers: [
        LocalRestApiSectionRoutesService,
        {
          provide: Store,
          useValue: {
            select: (selector: unknown) =>
              selector === selectTodayTaskIds
                ? of(['t1', 't2', 't3', 't4', 't5', 'sub'])
                : sections$.pipe(map(selectAll)),
            dispatch: (action: Action) => {
              actions.push(action);
              sections$.next(sectionReducer(sections$.value, action));
            },
          },
        },
        {
          provide: TaskService,
          useValue: { allTasks$: of([{ id: 't1' }, { id: 'sub', parentId: 'x' }]) },
        },
        {
          provide: ProjectService,
          useValue: {
            list: signal([
              {
                id: 'p1',
                isArchived: false,
                taskIds: ['t1', 't2'],
                backlogTaskIds: ['later'],
              },
              { id: 'old', isArchived: true, taskIds: [], backlogTaskIds: [] },
            ] as unknown as Project[]),
          },
        },
      ],
    });
    service = TestBed.inject(LocalRestApiSectionRoutesService);
  });

  it('leaves other routes to other services', async () => {
    expect(await service.handle(request('GET', '/notes'))).toBeUndefined();
    expect(await service.handle(request('PUT', '/sections'))).toBeUndefined();
    expect(await service.handle(request('POST', '/sections/s1'))).toBeUndefined();
    expect(await service.handle(request('PATCH', '/sections/s1/x'))).toBeUndefined();
  });

  it('lists all sections or those of one context', async () => {
    const all = await handle(request('GET', '/sections'));
    expect(data<Section[]>(all).map((s) => s.id)).toEqual(['s1', 's2', 'p']);
    const today = await handle(
      request('GET', '/sections', undefined, { contextId: 'TODAY' }),
    );
    expect(data<Section[]>(today).map((s) => s.id)).toEqual(['s1', 's2']);
  });

  describe('POST /sections', () => {
    it('creates an open, empty section in Today by default', async () => {
      const response = await handle(request('POST', '/sections', { title: 'Deep work' }));
      expect(response.status).toBe(201);
      const { id, ...section } = data<Section>(response);
      expect(section).toEqual({
        contextId: 'TODAY',
        contextType: WorkContextType.TAG,
        title: 'Deep work',
        isExpanded: true,
        taskIds: [],
      });
      expect(id).toBeTruthy();
    });

    it('takes tasks without a section in with the same action', async () => {
      const response = await handle(
        request('POST', '/sections', {
          title: 'A',
          isExpanded: false,
          taskIds: ['t5', 't4'],
        }),
      );
      expect(data<Section>(response).taskIds).toEqual(['t5', 't4']);
      expect(data<Section>(response).isExpanded).toBe(false);
      expect(actionTypes()).toEqual([addSection.type]);
    });

    it('moves tasks out of other sections of the context only', async () => {
      const response = await handle(
        request('POST', '/sections', { title: 'A', taskIds: ['t1', 't4', 't3', 't5'] }),
      );
      expect(data<Section>(response).taskIds).toEqual(['t1', 't4', 't3', 't5']);
      expect(taskIdsBySection()).toEqual(
        jasmine.objectContaining({ s1: ['t2'], s2: [], p: ['t1'] }),
      );
      expect(actionTypes()).toEqual([
        addSection.type,
        addTaskToSection.type,
        addTaskToSection.type,
      ]);
    });

    it('creates a section in a project', async () => {
      const response = await handle(
        request('POST', '/sections', { title: 'A', contextId: 'p1', taskIds: ['t2'] }),
      );
      expect(data<Section>(response)).toEqual(
        jasmine.objectContaining({
          contextId: 'p1',
          contextType: WorkContextType.PROJECT,
          taskIds: ['t2'],
        }),
      );
    });

    (
      [
        ['no title', {}, 'INVALID_INPUT'],
        ['an empty title', { title: '  ' }, 'INVALID_INPUT'],
        ['an unknown field', { title: 'A', color: 'red' }, 'UNSUPPORTED_FIELD'],
        ['wrong types', { title: 'A', taskIds: 't1' }, 'INVALID_INPUT'],
        ['an unknown project', { title: 'A', contextId: 'nope' }, 'PROJECT_NOT_FOUND'],
        ['an archived project', { title: 'A', contextId: 'old' }, 'PROJECT_NOT_FOUND'],
        ['duplicate tasks', { title: 'A', taskIds: ['t1', 't1'] }, 'INVALID_INPUT'],
        ['a subtask', { title: 'A', taskIds: ['sub'] }, 'INVALID_INPUT'],
        ['a task not in Today', { title: 'A', taskIds: ['notToday'] }, 'INVALID_INPUT'],
        [
          'a task of another project',
          { title: 'A', contextId: 'p1', taskIds: ['t3'] },
          'INVALID_INPUT',
        ],
        [
          'a task in the backlog of the project',
          { title: 'A', contextId: 'p1', taskIds: ['later'] },
          'INVALID_INPUT',
        ],
      ] as const
    ).forEach(([name, body, code]) => {
      it(`rejects ${name} and changes nothing`, async () => {
        expect(errorCode(await handle(request('POST', '/sections', body)))).toBe(code);
        expect(actions).toEqual([]);
      });
    });

    it('names the rejected tasks', async () => {
      const { body } = await handle(
        request('POST', '/sections', { title: 'A', taskIds: ['t1', 'notToday', 'nope'] }),
      );
      expect(body.ok ? undefined : body.error.details).toEqual({
        taskIds: ['notToday', 'nope'],
      });
    });
  });

  describe('PATCH /sections/:id', () => {
    it('updates title and state in one action', async () => {
      const response = await handle(
        request('PATCH', '/sections/s1', { title: 'New', isExpanded: false }),
      );
      expect(response.status).toBe(200);
      expect(data<Section>(response)).toEqual(
        jasmine.objectContaining({
          title: 'New',
          isExpanded: false,
          taskIds: ['t1', 't2'],
        }),
      );
      expect(actionTypes()).toEqual([updateSection.type]);
    });

    (
      [
        ['reorders', ['t2', 't1'], { s1: ['t2', 't1'], s2: ['t3'] }],
        ['adds in the middle', ['t1', 't4', 't2'], { s1: ['t1', 't4', 't2'] }],
        ['takes over from another section', ['t3', 't1', 't2'], { s2: [] }],
        ['takes tasks out', ['t2'], { s1: ['t2'] }],
        ['replaces everything', ['t5', 't3', 't4'], { s1: ['t5', 't3', 't4'], s2: [] }],
        ['empties', [], { s1: [] }],
      ] as [string, string[], Record<string, string[]>][]
    ).forEach(([name, taskIds, expected]) => {
      it(`${name} with the actions of drag and drop`, async () => {
        const response = await handle(request('PATCH', '/sections/s1', { taskIds }));
        expect(data<Section>(response).taskIds).toEqual(taskIds);
        expect(taskIdsBySection()).toEqual(
          jasmine.objectContaining({ ...expected, p: ['t1'] }),
        );
        // A whole array would lose what another device does at the same time.
        expect(actionTypes()).not.toContain(updateSection.type);
      });
    });

    it('moves one task in a long section with one action, up or down', async () => {
      const move = async (taskIds: string[]): Promise<void> => {
        actions = [];
        const response = await handle(request('PATCH', '/sections/s1', { taskIds }));
        expect(data<Section>(response).taskIds).toEqual(taskIds);
        expect(actionTypes()).toEqual([addTaskToSection.type]);
      };
      await handle(
        request('PATCH', '/sections/s1', { taskIds: ['t1', 't2', 't3', 't4', 't5'] }),
      );
      await move(['t2', 't3', 't4', 't5', 't1']);
      await move(['t1', 't2', 't3', 't4', 't5']);
      await move(['t1', 't2', 't4', 't5', 't3']);
      await move(['t1', 't5', 't2', 't4', 't3']);
    });

    it('reaches every order of a section', async () => {
      const permute = (ids: string[]): string[][] =>
        ids.length < 2
          ? [ids]
          : ids.flatMap((id) =>
              permute(ids.filter((other) => other !== id)).map((rest) => [id, ...rest]),
            );
      for (const taskIds of permute(['t1', 't2', 't3', 't4'])) {
        const response = await handle(request('PATCH', '/sections/s1', { taskIds }));
        expect(data<Section>(response).taskIds).toEqual(taskIds);
      }
    });

    it('writes one action for one added task', async () => {
      await handle(request('PATCH', '/sections/s1', { taskIds: ['t1', 't4', 't2'] }));
      expect(actions).toEqual([
        jasmine.objectContaining({
          type: addTaskToSection.type,
          sectionId: 's1',
          taskId: 't4',
          afterTaskId: 't1',
          sourceSectionId: null,
        }),
      ]);
    });

    it('keeps the place in Today of a task it takes out', async () => {
      await handle(request('PATCH', '/sections/s1', { taskIds: ['t1'] }));
      expect(actions).toEqual([
        jasmine.objectContaining({
          type: removeTaskFromSection.type,
          taskId: 't2',
          workContextId: 'TODAY',
          workContextAfterTaskId: 't1',
        }),
      ]);
    });

    it('writes nothing when nothing changes', async () => {
      const same = { title: 'Section s1', isExpanded: true, taskIds: ['t1', 't2'] };
      expect((await handle(request('PATCH', '/sections/s1', same))).status).toBe(200);
      expect(actions).toEqual([]);
    });

    it('moves a section behind another one or to the top', async () => {
      const today = async (): Promise<string[]> =>
        data<Section[]>(
          await handle(request('GET', '/sections', undefined, { contextId: 'TODAY' })),
        ).map((s) => s.id);
      await handle(request('PATCH', '/sections/s1', { afterSectionId: 's2' }));
      expect(await today()).toEqual(['s2', 's1']);
      await handle(request('PATCH', '/sections/s1', { afterSectionId: null }));
      expect(await today()).toEqual(['s1', 's2']);
    });

    it('rejects a bad place, and a move mixed with other changes', async () => {
      for (const body of [
        { afterSectionId: 's1' },
        { afterSectionId: 'p' },
        { afterSectionId: 'nope' },
        { afterSectionId: null, title: 'A' },
      ]) {
        expect(errorCode(await handle(request('PATCH', '/sections/s1', body)))).toBe(
          'INVALID_INPUT',
        );
      }
      expect(actions).toEqual([]);
    });

    it('answers 404 for an unknown section', async () => {
      const response = await handle(request('PATCH', '/sections/nope', { title: 'A' }));
      expect(errorCode(response)).toBe('SECTION_NOT_FOUND');
    });
  });

  it('deletes a section', async () => {
    const response = await handle(request('DELETE', '/sections/s1'));
    expect(data(response)).toEqual({ deleted: true, id: 's1' });
    expect(Object.keys(taskIdsBySection())).toEqual(['s2', 'p']);
    expect(errorCode(await handle(request('DELETE', '/sections/nope')))).toBe(
      'SECTION_NOT_FOUND',
    );
  });
});
