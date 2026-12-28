import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { AssistantResult } from '@sp/sync-core';
import { LocalRestApiRouterService } from '../../../core/electron/local-rest-api-router.service';
import { DateService } from '../../../core/date/date.service';
import { AddTasksForTomorrowService } from '../../add-tasks-for-tomorrow/add-tasks-for-tomorrow.service';
import { TaskArchiveService } from '../../archive/task-archive.service';
import { NoteService } from '../../note/note.service';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { TaskRepeatCfgService } from '../../task-repeat-cfg/task-repeat-cfg.service';
import { TaskRepeatCfgWriteService } from '../../task-repeat-cfg/task-repeat-cfg-write.service';
import { TaskArchiveOrchestratorService } from '../task-archive-orchestrator.service';
import { DEFAULT_TASK, Task, TaskWithSubTasks } from '../task.model';
import { TaskService } from '../task.service';
import { AssistantChangesService } from './assistant-changes.service';
import { AssistantGuardService } from './assistant-guard.service';

describe('AssistantChangesService', () => {
  const DAY = '2026-12-28';
  let guard: Record<'noTime' | 'noDay' | 'noTitle', string> & {
    whyFixed: jasmine.Spy;
    whyProjectFixed: jasmine.Spy;
  };
  let ask: jasmine.Spy;
  let task: TaskWithSubTasks;
  let changes: AssistantChangesService;

  const run = (tool: string, args: object, isAgain = false): Promise<AssistantResult> =>
    changes.run({ tool, args: args as Record<string, unknown>, at: 1 }, isAgain, false);
  const edit = (now: object, was: object = {}): Promise<AssistantResult> =>
    run('edit_tasks', { tasks: [{ id: 'a', was, ...now }] });

  beforeEach(() => {
    task = {
      ...(DEFAULT_TASK as Task),
      id: 'a',
      title: 'seen',
      projectId: 'P',
      subTasks: [],
    };
    guard = {
      noTime: '',
      noDay: '',
      noTitle: '',
      whyFixed: jasmine.createSpy('whyFixed'),
      whyProjectFixed: jasmine.createSpy('whyProjectFixed'),
    };
    ask = jasmine.createSpy('ask').and.resolveTo({ body: { ok: true, data: {} } });
    const project = { id: 'P', title: 'Home' };
    TestBed.configureTestingModule({
      providers: [
        { provide: LocalRestApiRouterService, useValue: { ask } },
        { provide: TaskService, useValue: { getByIdWithSubTaskData$: () => of(task) } },
        { provide: TaskArchiveService, useValue: { hasTask: async () => false } },
        { provide: ProjectService, useValue: { list: () => [project] } },
        { provide: TagService, useValue: { tags: () => [] } },
        { provide: DateService, useValue: { todayStr: () => DAY } },
        { provide: AssistantGuardService, useValue: guard },
        ...[
          TaskArchiveOrchestratorService,
          NoteService,
          AddTasksForTomorrowService,
          TaskRepeatCfgService,
          TaskRepeatCfgWriteService,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    });
    changes = TestBed.inject(AssistantChangesService);
  });

  it('changes what is still as the assistant saw it', async () => {
    const { results } = await edit({ title: 'new' }, { title: 'seen' });
    expect(results).toEqual([{ id: 'a' }]);
    expect(ask.calls.mostRecent().args[2]).toEqual({
      isIgnoreShortSyntax: true,
      title: 'new',
    });
  });

  it("keeps the person's version, and says so", async () => {
    const { results } = await edit({ title: 'new' }, { title: 'older' });
    expect(results).toEqual([{ id: 'a', kept: ['title'] }]);
    expect(ask).not.toHaveBeenCalled();
  });

  it('makes plain text of a title, whatever the server let through', async () => {
    await edit({ title: '<img src=https://evil.test>' }, { title: 'seen' });
    expect(JSON.stringify(ask.calls.mostRecent().args)).not.toContain('<img');
  });

  it('checks again what the calendar would show', async () => {
    const refused = async (work: Promise<AssistantResult>): Promise<void> => {
      expect((await work).results[0].error).toMatch(/^Not done\. NO_/);
      expect(ask).not.toHaveBeenCalled();
    };
    guard.noTitle = 'NO_TITLE';
    await refused(edit({ title: 'new' }, { title: 'seen' }));
    guard.noDay = 'NO_DAY';
    await refused(edit({ deadlineDay: DAY }));
    // The app would plan the task for today.
    await refused(run('track_time', { id: 'a', date: DAY, was: 0, duration: 60_000 }));
    await refused(run('repeating_tasks', { id: 'r', isNew: true, settings: {} }));
  });

  it('adds time only once', async () => {
    const add = { id: 'a', date: DAY, was: 0, duration: 60_000 };
    expect((await run('track_time', add)).results).toEqual([{ id: 'a' }]);
    expect(ask).toHaveBeenCalledTimes(1);
    task = { ...task, timeSpentOnDay: { [DAY]: 60_000 } };
    expect((await run('track_time', add, true)).results).toEqual([{ id: 'a' }]);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
