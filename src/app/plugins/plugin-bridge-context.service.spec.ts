import { TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { TranslateService } from '@ngx-translate/core';
import { EMPTY } from 'rxjs';
import { PluginBridgeContextService } from './plugin-bridge-context.service';
import { MAX_EML_FILE_SIZE } from '../core/drop-paste-input/eml-drop.service';
import { WorkContextService } from '../features/work-context/work-context.service';
import { TaskService } from '../features/tasks/task.service';
import { DateService } from '../core/date/date.service';
import {
  selectTaskById,
  selectTaskEntities,
} from '../features/tasks/store/task.selectors';
import { Task } from '../features/tasks/task.model';
import { Router } from '@angular/router';
import { selectProjectFeatureState } from '../features/project/store/project.selectors';
import { ProjectState } from '../features/project/project.model';

describe('PluginBridgeContextService', () => {
  let service: PluginBridgeContextService;
  let store: MockStore;
  let taskService: jasmine.SpyObj<TaskService>;
  let router: jasmine.SpyObj<Router>;

  beforeEach(() => {
    taskService = jasmine.createSpyObj('TaskService', ['setCurrentId']);
    router = jasmine.createSpyObj('Router', ['navigate']);
    router.navigate.and.resolveTo(true);
    TestBed.configureTestingModule({
      providers: [
        PluginBridgeContextService,
        provideMockStore(),
        { provide: TaskService, useValue: taskService },
        { provide: Router, useValue: router },
        { provide: WorkContextService, useValue: { activeWorkContext$: EMPTY } },
        {
          provide: DateService,
          useValue: {
            todayStr: () => '2026-10-30',
            getStartOfNextDayDiffMs: () => 4 * 60 * 60 * 1000,
          },
        },
        { provide: TranslateService, useValue: { instant: (key: string) => key } },
      ],
    });
    service = TestBed.inject(PluginBridgeContextService);
    store = TestBed.inject(MockStore);
  });

  afterEach(() => store.resetSelectors());

  it('reports the logical day with its offset', async () => {
    expect(await service.getDayContext()).toEqual({
      todayStr: '2026-10-30',
      startOfNextDayDiffMs: 4 * 60 * 60 * 1000,
    });
  });

  it('starts tracking an open task the way the play button does', async () => {
    store.overrideSelector(selectTaskById, {
      id: 'task-1',
      isDone: false,
      subTaskIds: [],
    } as unknown as Task);
    await service.startTracking('task-1');
    expect(taskService.setCurrentId).toHaveBeenCalledWith('task-1');
  });

  it('refuses to track an unknown or done task', async () => {
    store.overrideSelector(selectTaskById, undefined as unknown as Task);
    await expectAsync(service.startTracking('missing')).toBeRejected();

    store.overrideSelector(selectTaskById, {
      id: 'task-2',
      isDone: true,
      subTaskIds: [],
    } as unknown as Task);
    store.refreshState();
    await expectAsync(service.startTracking('task-2')).toBeRejected();
    expect(taskService.setCurrentId).not.toHaveBeenCalled();
  });

  it('tracks a parent with an open subtask, refuses one whose subtasks are all done', async () => {
    store.overrideSelector(selectTaskById, {
      id: 'parent',
      isDone: false,
      subTaskIds: ['s1', 's2'],
    } as unknown as Task);
    store.overrideSelector(selectTaskEntities, {
      s1: { id: 's1', isDone: true } as Task,
      s2: { id: 's2', isDone: false } as Task,
    });
    await service.startTracking('parent');
    expect(taskService.setCurrentId).toHaveBeenCalledWith('parent');

    taskService.setCurrentId.calls.reset();
    store.overrideSelector(selectTaskEntities, {
      s1: { id: 's1', isDone: true } as Task,
      s2: { id: 's2', isDone: true } as Task,
    });
    store.refreshState();
    await expectAsync(service.startTracking('parent')).toBeRejected();
    expect(taskService.setCurrentId).not.toHaveBeenCalled();
  });

  it('stops tracking', async () => {
    await service.stopTracking();
    expect(taskService.setCurrentId).toHaveBeenCalledWith(null);
  });

  it('opens an existing project on its task list', async () => {
    store.overrideSelector(selectProjectFeatureState, {
      ids: ['p1'],
      entities: { p1: { id: 'p1' } },
    } as unknown as ProjectState);
    await service.openProject('p1');
    expect(router.navigate).toHaveBeenCalledWith(['/project', 'p1', 'tasks']);
  });

  it('rejects when navigation to the project is blocked', async () => {
    store.overrideSelector(selectProjectFeatureState, {
      ids: ['p1'],
      entities: { p1: { id: 'p1' } },
    } as unknown as ProjectState);
    router.navigate.and.resolveTo(false);
    await expectAsync(service.openProject('p1')).toBeRejected();
  });

  it('refuses to open an unknown project', async () => {
    store.overrideSelector(selectProjectFeatureState, {
      ids: [],
      entities: {},
    } as unknown as ProjectState);
    await expectAsync(service.openProject('missing')).toBeRejected();
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('parses an email from a string or from bytes', async () => {
    const eml = 'From: Alice <alice@example.com>\r\nSubject: Grüße\r\n\r\nHällo';
    const expected = {
      from: { address: 'alice@example.com', name: 'Alice' },
      subject: 'Grüße',
      text: 'Hällo',
    };
    expect(await service.parseEml(eml)).toEqual(expected);
    expect(await service.parseEml(new TextEncoder().encode(eml))).toEqual(expected);
  });

  it('refuses to parse other types, too large input and non-emails', async () => {
    await expectAsync(service.parseEml({} as unknown as string)).toBeRejectedWithError(
      /string or a Uint8Array/,
    );
    await expectAsync(
      service.parseEml(new Uint8Array(MAX_EML_FILE_SIZE + 1)),
    ).toBeRejectedWithError(/too large/);
    await expectAsync(service.parseEml('not an email')).toBeRejectedWithError(
      /Invalid EML/,
    );
  });
});
