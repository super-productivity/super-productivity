import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { BehaviorSubject, of } from 'rxjs';
import { LocalRestApiSectionRoutesService } from './local-rest-api-section-routes.service';
import { SectionService } from './section.service';
import { Section } from './section.model';
import { ProjectService } from '../project/project.service';
import { Project } from '../project/project.model';
import { TaskService } from '../tasks/task.service';
import { Task } from '../tasks/task.model';
import { WorkContextType } from '../work-context/work-context.model';
import { selectTodayTaskIds } from '../work-context/store/work-context.selectors';
import {
  LocalRestApiRequestPayload,
  LocalRestApiResponsePayload,
} from '../../../../electron/shared-with-frontend/local-rest-api.model';

describe('LocalRestApiSectionRoutesService', () => {
  let service: LocalRestApiSectionRoutesService;
  let sectionServiceMock: jasmine.SpyObj<SectionService>;
  let sections$: BehaviorSubject<Section[]>;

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

  const expectNoChange = (): void => {
    expect(sectionServiceMock.addSection).not.toHaveBeenCalled();
    expect(sectionServiceMock.updateSection).not.toHaveBeenCalled();
    expect(sectionServiceMock.updateSectionOrder).not.toHaveBeenCalled();
    expect(sectionServiceMock.deleteSection).not.toHaveBeenCalled();
  };

  beforeEach(() => {
    sections$ = new BehaviorSubject<Section[]>([
      createSection('s1', { taskIds: ['t1', 't2'] }),
      createSection('s2', { taskIds: ['t3'] }),
      createSection('p', {
        contextId: 'p1',
        contextType: WorkContextType.PROJECT,
        taskIds: ['t1'],
      }),
    ]);

    sectionServiceMock = jasmine.createSpyObj<SectionService>('SectionService', [
      'addSection',
      'updateSection',
      'updateSectionOrder',
      'deleteSection',
    ]);
    sectionServiceMock.addSection.and.callFake(
      (title, contextId, contextType, initial = {}) => {
        sections$.next([
          ...sections$.value,
          createSection('new', { title, contextId, contextType, ...initial }),
        ]);
        return 'new';
      },
    );
    sectionServiceMock.updateSection.and.callFake((id, changes) => {
      sections$.next(
        sections$.value.map((s) => (s.id === id ? { ...s, ...changes } : s)),
      );
    });

    const task = (id: string, overrides: Partial<Task> = {}): Task =>
      ({ id, projectId: 'p1', ...overrides }) as Task;

    TestBed.configureTestingModule({
      providers: [
        LocalRestApiSectionRoutesService,
        { provide: SectionService, useValue: sectionServiceMock },
        {
          provide: Store,
          useValue: {
            select: (selector: unknown) =>
              selector === selectTodayTaskIds
                ? of(['t1', 't2', 't3', 't4', 'sub'])
                : sections$,
          },
        },
        {
          provide: TaskService,
          useValue: {
            allTasks$: of([
              task('t1'),
              task('t2'),
              task('t3', { projectId: 'p2' }),
              task('t4'),
              task('notToday'),
              task('sub', { parentId: 't1' }),
            ]),
          },
        },
        {
          provide: ProjectService,
          useValue: {
            list: signal([
              { id: 'p1', isArchived: false },
              { id: 'old', isArchived: true },
            ] as Project[]),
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
      expect(sectionServiceMock.addSection).toHaveBeenCalledOnceWith(
        'Deep work',
        'TODAY',
        WorkContextType.TAG,
        { isExpanded: true, taskIds: [] },
      );
      expect(data<Section>(response).id).toBe('new');
    });

    it('takes its tasks out of the other sections of the context only', async () => {
      await handle(
        request('POST', '/sections', {
          title: 'A',
          isExpanded: false,
          taskIds: ['t4', 't1'],
        }),
      );
      expect(sectionServiceMock.updateSection).toHaveBeenCalledOnceWith('s1', {
        taskIds: ['t2'],
      });
      expect(sectionServiceMock.addSection).toHaveBeenCalledOnceWith(
        'A',
        'TODAY',
        WorkContextType.TAG,
        { isExpanded: false, taskIds: ['t4', 't1'] },
      );
    });

    it('creates a section in a project', async () => {
      await handle(
        request('POST', '/sections', { title: 'A', contextId: 'p1', taskIds: ['t2'] }),
      );
      expect(sectionServiceMock.addSection).toHaveBeenCalledOnceWith(
        'A',
        'p1',
        WorkContextType.PROJECT,
        { isExpanded: true, taskIds: ['t2'] },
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
      ] as const
    ).forEach(([name, body, code]) => {
      it(`rejects ${name} and changes nothing`, async () => {
        expect(errorCode(await handle(request('POST', '/sections', body)))).toBe(code);
        expectNoChange();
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
    it('updates title, state and tasks in one change', async () => {
      const response = await handle(
        request('PATCH', '/sections/s1', {
          title: 'New',
          isExpanded: false,
          taskIds: ['t2', 't1'],
        }),
      );
      expect(response.status).toBe(200);
      expect(sectionServiceMock.updateSection).toHaveBeenCalledOnceWith('s1', {
        title: 'New',
        isExpanded: false,
        taskIds: ['t2', 't1'],
      });
    });

    it('moves a task over from another section', async () => {
      await handle(request('PATCH', '/sections/s2', { taskIds: ['t1', 't3'] }));
      expect(sections$.value.map((s) => s.taskIds)).toEqual([
        ['t2'],
        ['t1', 't3'],
        ['t1'],
      ]);
    });

    it('writes nothing when nothing changes', async () => {
      const same = { title: 'Section s1', isExpanded: true, taskIds: ['t1', 't2'] };
      expect((await handle(request('PATCH', '/sections/s1', same))).status).toBe(200);
      expectNoChange();
    });

    it('moves a section behind another one or to the top', async () => {
      await handle(request('PATCH', '/sections/s1', { afterSectionId: 's2' }));
      expect(sectionServiceMock.updateSectionOrder).toHaveBeenCalledOnceWith('TODAY', [
        's2',
        's1',
      ]);
      sectionServiceMock.updateSectionOrder.calls.reset();
      await handle(request('PATCH', '/sections/s2', { afterSectionId: null }));
      expect(sectionServiceMock.updateSectionOrder).toHaveBeenCalledOnceWith('TODAY', [
        's2',
        's1',
      ]);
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
      expectNoChange();
    });

    it('answers 404 for an unknown section', async () => {
      const response = await handle(request('PATCH', '/sections/nope', { title: 'A' }));
      expect(errorCode(response)).toBe('SECTION_NOT_FOUND');
    });
  });

  it('deletes a section', async () => {
    const response = await handle(request('DELETE', '/sections/s1'));
    expect(data(response)).toEqual({ deleted: true, id: 's1' });
    expect(sectionServiceMock.deleteSection).toHaveBeenCalledOnceWith('s1');
    expect(errorCode(await handle(request('DELETE', '/sections/nope')))).toBe(
      'SECTION_NOT_FOUND',
    );
  });
});
