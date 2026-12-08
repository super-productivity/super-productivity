import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { ActivatedRoute, convertToParamMap, ParamMap, Router } from '@angular/router';
import { NoteService } from '../../features/note/note.service';
import { Note } from '../../features/note/note.model';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { MenuTreeService } from '../../features/menu-tree/menu-tree.service';

import { SearchPageComponent } from './search-page.component';
import { TaskService } from '../../features/tasks/task.service';
import { TaskArchiveOrchestratorService } from '../../features/tasks/task-archive-orchestrator.service';
import { ProjectService } from '../../features/project/project.service';
import { TagService } from '../../features/tag/tag.service';
import { NavigateToTaskService } from '../../core-ui/navigate-to-task/navigate-to-task.service';
import { BehaviorSubject } from 'rxjs';
import { Task } from '../../features/tasks/task.model';
import { Project } from '../../features/project/project.model';
import { Tag } from '../../features/tag/tag.model';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideTranslateService } from '@ngx-translate/core';
import { SearchItem } from './search-page.model';
import { RecentlyDeletedService } from '../../features/tasks/recently-deleted/recently-deleted.service';
import { RecentlyDeletedEntry } from '../../features/tasks/recently-deleted/recently-deleted.util';

// Minimal stub task matching the Task interface shape
const createTask = (overrides: Partial<Task> = {}): Task =>
  ({
    id: 'task-1',
    title: 'Test Task',
    notes: '',
    parentId: null,
    projectId: null,
    tagIds: ['tag-1'],
    issueType: null,
    timeSpentOnDay: {},
    created: 1000,
    subTaskIds: [],
    isDone: false,
    ...overrides,
  }) as Task;

const createProject = (overrides: Partial<Project> = {}): Project =>
  ({
    id: 'proj-1',
    title: 'Test Project',
    icon: 'list',
    color: '#000',
    ...overrides,
  }) as Project;

const createTag = (overrides: Partial<Tag> = {}): Tag =>
  ({
    id: 'tag-1',
    title: 'Test Tag',
    icon: 'label',
    color: '#fff',
    ...overrides,
  }) as Tag;

describe('SearchPageComponent', () => {
  let fixture: ComponentFixture<SearchPageComponent>;
  let component: SearchPageComponent;

  let allTasks$: BehaviorSubject<Task[]>;
  let archivedTasks: Task[];
  let projectList$: BehaviorSubject<Project[]>;
  let projectParams$: BehaviorSubject<ParamMap>;
  let archivedProjects$: BehaviorSubject<Project[]>;
  let tags$: BehaviorSubject<Tag[]>;
  let notes$: BehaviorSubject<Note[]>;
  let projectFolderMapSignal: WritableSignal<Map<string, string>>;
  let tagFolderMapSignal: WritableSignal<Map<string, string>>;

  let taskServiceSpy: jasmine.SpyObj<TaskService>;
  let taskArchiveOrchestrator: jasmine.SpyObj<TaskArchiveOrchestratorService>;
  let navigateToTaskServiceSpy: jasmine.SpyObj<NavigateToTaskService>;
  let routerSpy: jasmine.SpyObj<Router>;
  let layoutServiceSpy: jasmine.SpyObj<LayoutService>;
  let deletedEntries: RecentlyDeletedEntry[];
  let recentlyDeletedSpy: jasmine.SpyObj<RecentlyDeletedService>;

  beforeEach(async () => {
    allTasks$ = new BehaviorSubject<Task[]>([]);
    archivedTasks = [];
    projectList$ = new BehaviorSubject<Project[]>([createProject()]);
    projectParams$ = new BehaviorSubject(convertToParamMap({}));
    archivedProjects$ = new BehaviorSubject<Project[]>([]);
    tags$ = new BehaviorSubject<Tag[]>([createTag()]);
    notes$ = new BehaviorSubject<Note[]>([]);
    projectFolderMapSignal = signal<Map<string, string>>(new Map());
    tagFolderMapSignal = signal<Map<string, string>>(new Map());

    taskServiceSpy = jasmine.createSpyObj('TaskService', [], {
      allTasks$,
    });
    taskArchiveOrchestrator = jasmine.createSpyObj('TaskArchiveOrchestratorService', [
      'getArchivedTasks',
    ]);
    taskArchiveOrchestrator.getArchivedTasks.and.callFake(() =>
      Promise.resolve(archivedTasks),
    );

    navigateToTaskServiceSpy = jasmine.createSpyObj('NavigateToTaskService', [
      'navigate',
    ]);
    navigateToTaskServiceSpy.navigate.and.returnValue(Promise.resolve(true));

    routerSpy = jasmine.createSpyObj('Router', ['navigate']);
    routerSpy.navigate.and.returnValue(Promise.resolve(true));

    deletedEntries = [];
    recentlyDeletedSpy = jasmine.createSpyObj('RecentlyDeletedService', [
      'getEntries',
      'restore',
    ]);
    recentlyDeletedSpy.getEntries.and.callFake(() => Promise.resolve(deletedEntries));
    recentlyDeletedSpy.restore.and.resolveTo();

    layoutServiceSpy = jasmine.createSpyObj('LayoutService', ['toggleNotes'], {
      isShowNotes: signal(false),
    });

    await TestBed.configureTestingModule({
      imports: [SearchPageComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        { provide: TaskService, useValue: taskServiceSpy },
        { provide: TaskArchiveOrchestratorService, useValue: taskArchiveOrchestrator },
        {
          provide: ProjectService,
          useValue: {
            list$: projectList$,
            archived$: archivedProjects$,
          },
        },
        { provide: TagService, useValue: { tags$: tags$ } },
        {
          provide: NavigateToTaskService,
          useValue: navigateToTaskServiceSpy,
        },
        { provide: NoteService, useValue: { notes$ } },
        { provide: Router, useValue: routerSpy },
        { provide: ActivatedRoute, useValue: { queryParamMap: projectParams$ } },
        { provide: LayoutService, useValue: layoutServiceSpy },
        { provide: RecentlyDeletedService, useValue: recentlyDeletedSpy },
        {
          provide: MenuTreeService,
          useValue: {
            projectFolderMap: projectFolderMapSignal,
            tagFolderMap: tagFolderMapSignal,
          },
        },
      ],
    })
      .overrideComponent(SearchPageComponent, {
        set: {
          template: '<input #inputEl>',
        },
      })
      .compileComponents();

    fixture = TestBed.createComponent(SearchPageComponent);
    component = fixture.componentInstance;
  });

  let latestResults: SearchItem[];

  const initAndFlush = (): void => {
    component.ngOnInit();
    // Subscribe early so we capture all emissions
    latestResults = [];
    component.filteredResults$.subscribe((r) => (latestResults = r));
    fixture.detectChanges();
    // Flush the archive promise (microtask)
    tick();
  };

  const typeAndFlush = (term: string): void => {
    component.searchForm.setValue(term);
    tick(150);
  };

  // --- Behavioral tests ---

  it('scopes before the result limit and follows project changes without clearing the query', fakeAsync(() => {
    projectList$.next([
      createProject({ id: 'proj-1', title: 'Same name' }),
      createProject({ id: 'other', title: 'Same name' }),
    ]);
    allTasks$.next([
      ...Array.from({ length: 60 }, (_, i) =>
        createTask({ id: `other-${i}`, title: 'Needle', projectId: 'other' }),
      ),
      createTask({ id: 'wanted', title: 'Needle', projectId: 'proj-1' }),
      createTask({
        id: 'child',
        title: 'Needle child',
        projectId: 'proj-1',
        parentId: 'wanted',
      }),
    ]);
    projectParams$.next(convertToParamMap({ projectId: 'proj-1' }));
    initAndFlush();
    typeAndFlush('needle');
    expect(latestResults.map((item) => item.id)).toEqual(['wanted', 'child']);
    projectParams$.next(convertToParamMap({ projectId: 'other' }));
    tick(150);
    expect(latestResults.length).toBe(50);
    expect(latestResults.every((item) => item.projectId === 'other')).toBeTrue();
    expect(component.searchForm.value).toBe('needle');
    projectParams$.next(convertToParamMap({ projectId: 'missing' }));
    tick(150);
    expect(latestResults).toEqual([]);
    projectParams$.next(convertToParamMap({}));
    tick(150);
    expect(latestResults.length).toBe(50);
  }));

  it('only reports hidden completed matches within the selected project', fakeAsync(() => {
    allTasks$.next([
      createTask({ id: 'done-other', title: 'Needle', projectId: 'other', isDone: true }),
    ]);
    archivedTasks.push(
      createTask({ id: 'archived', title: 'Needle', projectId: 'proj-1' }),
    );
    projectParams$.next(convertToParamMap({ projectId: 'empty' }));
    initAndFlush();
    let hidden = false;
    component.hasHiddenCompleted$.subscribe((value) => (hidden = value));
    typeAndFlush('needle');
    expect(hidden).toBeFalse();
    projectParams$.next(convertToParamMap({ projectId: 'proj-1' }));
    tick(150);
    expect(hidden).toBeTrue();
    component.includeCompletedForm.setValue(true);
    tick(150);
    expect(latestResults.map((item) => item.id)).toEqual(['archived']);
    expect(hidden).toBeFalse();
  }));

  it('keeps project notes and excludes unrelated notes and tags', fakeAsync(() => {
    notes$.next([
      { id: 'note-in', content: 'Needle', projectId: 'proj-1' } as Note,
      { id: 'note-out', content: 'Needle', projectId: 'other' } as Note,
    ]);
    tags$.next([createTag({ title: 'Needle' })]);
    projectParams$.next(convertToParamMap({ projectId: 'proj-1' }));
    initAndFlush();
    typeAndFlush('needle');
    expect(latestResults.map((item) => item.id)).toEqual(['note-in']);
  }));

  it('keeps archived projects selectable and shows when the selected project disappears', fakeAsync(() => {
    archivedProjects$.next([
      createProject({ id: 'old', title: 'Archived', isArchived: true }),
    ]);
    projectParams$.next(convertToParamMap({ projectId: 'old' }));
    let options!: { projects: Project[]; missingProjectId: string };
    component.projectOptions$.subscribe((value) => (options = value));
    expect(options.projects.map((project) => project.id)).toEqual(['old', 'proj-1']);
    expect(options.missingProjectId).toBe('');
    archivedProjects$.next([]);
    expect(options.missingProjectId).toBe('old');
    projectParams$.next(convertToParamMap({}));
    expect(options.missingProjectId).toBe('');
  }));

  it('should return empty array for empty search', fakeAsync(() => {
    initAndFlush();
    typeAndFlush('');
    expect(latestResults).toEqual([]);
  }));

  it('should return empty array for whitespace-only search', fakeAsync(() => {
    initAndFlush();
    typeAndFlush('   ');
    expect(latestResults).toEqual([]);
  }));

  it('should find tasks by title (case-insensitive)', fakeAsync(() => {
    allTasks$.next([createTask({ id: 't1', title: 'Buy Groceries' })]);
    initAndFlush();
    typeAndFlush('buy');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].id).toBe('t1');
  }));

  it('should find tasks by notes (case-insensitive)', fakeAsync(() => {
    allTasks$.next([
      createTask({ id: 't1', title: 'My Task', notes: 'Remember to call Bob' }),
    ]);
    initAndFlush();
    typeAndFlush('BOB');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].id).toBe('t1');
  }));

  it('finds an attachment URL including its query parameters', fakeAsync(() => {
    allTasks$.next([
      createTask({
        id: 'linked-task',
        attachments: [
          { id: 'link', type: 'LINK', path: 'https://example.com/ticket?id=SP-123' },
        ],
      }),
      createTask({ id: 'no-attachments', attachments: [] }),
    ]);
    initAndFlush();
    typeAndFlush('sp-123');
    expect(latestResults.map((item) => item.id)).toEqual(['linked-task']);
    typeAndFlush('https://example.com/ticket');
    expect(latestResults.map((item) => item.id)).toEqual(['linked-task']);
  }));

  it('finds archived tasks by attachment URL when completed tasks are included', fakeAsync(() => {
    taskArchiveOrchestrator.getArchivedTasks.and.resolveTo([
      createTask({
        id: 'archived-link',
        attachments: [
          { id: 'link', type: 'LINK', path: 'https://example.com/ARCHIVE-42' },
        ],
      }),
    ]);
    fixture = TestBed.createComponent(SearchPageComponent);
    component = fixture.componentInstance;
    initAndFlush();
    typeAndFlush('archive-42');
    expect(latestResults).toEqual([]);
    component.includeCompletedForm.setValue(true);
    tick(150);
    expect(latestResults.map((item) => item.id)).toEqual(['archived-link']);
  }));

  it('does not search non-link attachment paths or combine separate URLs', fakeAsync(() => {
    allTasks$.next([
      createTask({
        attachments: [
          { id: 'file', type: 'FILE', path: '/private/file-only' },
          { id: 'one', type: 'LINK', path: 'https://example.com/end' },
          { id: 'two', type: 'LINK', path: 'https://example.com/start' },
          { id: 'legacy', type: 'LINK' },
        ],
      }),
    ]);
    initAndFlush();
    typeAndFlush('file-only');
    expect(latestResults).toEqual([]);
    typeAndFlush('endhttps');
    expect(latestResults).toEqual([]);
  }));

  it('should limit results to 50', fakeAsync(() => {
    const tasks = Array.from({ length: 60 }, (_, i) =>
      createTask({ id: `t${i}`, title: `Match Task ${i}` }),
    );
    allTasks$.next(tasks);
    initAndFlush();
    typeAndFlush('Match');
    expect(latestResults.length).toBe(50);
  }));

  it('should debounce search by 150ms', fakeAsync(() => {
    allTasks$.next([createTask({ id: 't1', title: 'Hello World' })]);
    initAndFlush();

    component.searchForm.setValue('Hello');
    tick(100); // before debounce fires
    expect(latestResults).toEqual([]); // debounce hasn't fired yet

    tick(50); // now 150ms total
    expect(latestResults.length).toBe(1);
  }));

  it('should resolve subtask tagId from parent task', fakeAsync(() => {
    const parent = createTask({
      id: 'parent-1',
      title: 'Parent',
      tagIds: ['tag-parent'],
    });
    const child = createTask({
      id: 'child-1',
      title: 'Child Task',
      parentId: 'parent-1',
      tagIds: [],
    });
    tags$.next([createTag({ id: 'tag-parent', title: 'Parent Tag', icon: 'star' })]);
    allTasks$.next([parent, child]);
    initAndFlush();
    typeAndFlush('Child');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].tagId).toBe('tag-parent');
    expect(latestResults[0].parentTitle).toBe('Parent');
  }));

  it("should prefer subtask's own tagId over parent's when both have tags (#7756)", fakeAsync(() => {
    const parent = createTask({
      id: 'parent-2',
      title: 'Parent2',
      tagIds: ['tag-parent'],
    });
    const child = createTask({
      id: 'child-2',
      title: 'Tagged Child',
      parentId: 'parent-2',
      tagIds: ['tag-own'],
    });
    tags$.next([
      createTag({ id: 'tag-parent', title: 'Parent Tag', icon: 'star' }),
      createTag({ id: 'tag-own', title: 'Own Tag', icon: 'label' }),
    ]);
    allTasks$.next([parent, child]);
    initAndFlush();
    typeAndFlush('Tagged');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].tagId).toBe('tag-own');
  }));

  it('should use project context for tasks with projectId', fakeAsync(() => {
    projectList$.next([createProject({ id: 'proj-1', title: 'My Project' })]);
    allTasks$.next([
      createTask({ id: 't1', title: 'Project Task', projectId: 'proj-1' }),
    ]);
    initAndFlush();
    typeAndFlush('Project');
    // 'Project' now also matches the project result itself (#10223), so assert
    // on the task item specifically.
    const taskItem = latestResults.find((r) => r.id === 't1');
    expect(taskItem?.ctx.title).toBe('My Project');
  }));

  it('should use tag context for tasks without projectId', fakeAsync(() => {
    tags$.next([createTag({ id: 'tag-1', title: 'My Tag', icon: 'label' })]);
    allTasks$.next([
      createTask({
        id: 't1',
        title: 'Tag Task',
        projectId: '',
        tagIds: ['tag-1'],
      }),
    ]);
    initAndFlush();
    typeAndFlush('Tag');
    // 'Tag' now also matches the tag result itself (#10223), so assert on the
    // task item specifically.
    const taskItem = latestResults.find((r) => r.id === 't1');
    expect(taskItem?.ctx.title).toBe('My Tag');
  }));

  it('should reflect isDone state on the result item (#7807)', fakeAsync(() => {
    const task = createTask({ id: 't1', title: 'Finish report', isDone: false });
    allTasks$.next([task]);
    initAndFlush();
    component.includeCompletedForm.setValue(true);
    tick(150);
    typeAndFlush('Finish');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].isDone).toBe(false);

    // Mark the task done — the search result must update without re-mounting
    allTasks$.next([{ ...task, isDone: true }]);
    tick(150);
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].isDone).toBe(true);
  }));

  it('should hide completed active tasks by default (#5943)', fakeAsync(() => {
    allTasks$.next([
      createTask({ id: 'open-task', title: 'Quarterly report', isDone: false }),
      createTask({ id: 'done-task', title: 'Quarterly report done', isDone: true }),
    ]);
    initAndFlush();
    typeAndFlush('Quarterly report');
    expect(latestResults.map((item) => item.id)).toEqual(['open-task']);
  }));

  it('should include completed active tasks when enabled (#5943)', fakeAsync(() => {
    allTasks$.next([
      createTask({ id: 'open-task', title: 'Quarterly report', isDone: false }),
      createTask({ id: 'done-task', title: 'Quarterly report done', isDone: true }),
    ]);
    initAndFlush();
    component.includeCompletedForm.setValue(true);
    tick(150);
    typeAndFlush('Quarterly report');
    expect(latestResults.map((item) => item.id)).toEqual(['open-task', 'done-task']);
  }));

  it('should mark archive tasks with isArchiveTask=true', fakeAsync(() => {
    // Must set archive tasks before creating a new component instance,
    // because _searchableItems$ calls getArchivedTasks() at construction time.
    const archiveTask = createTask({ id: 'archived-1', title: 'Old Task' });
    taskArchiveOrchestrator.getArchivedTasks.and.returnValue(
      Promise.resolve([archiveTask]),
    );
    // Recreate component so the new archive promise is used
    fixture = TestBed.createComponent(SearchPageComponent);
    component = fixture.componentInstance;
    initAndFlush();
    component.includeCompletedForm.setValue(true);
    tick(150);
    typeAndFlush('Old');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].isArchiveTask).toBe(true);
  }));

  it('should hide archived tasks by default (#5943)', fakeAsync(() => {
    const archiveTask = createTask({ id: 'archived-1', title: 'Old Task' });
    taskArchiveOrchestrator.getArchivedTasks.and.returnValue(
      Promise.resolve([archiveTask]),
    );
    fixture = TestBed.createComponent(SearchPageComponent);
    component = fixture.componentInstance;
    initAndFlush();
    typeAndFlush('Old');
    expect(latestResults).toEqual([]);
  }));

  it('should include archived tasks when completed tasks are enabled (#5943)', fakeAsync(() => {
    const archiveTask = createTask({ id: 'archived-1', title: 'Old Task' });
    taskArchiveOrchestrator.getArchivedTasks.and.returnValue(
      Promise.resolve([archiveTask]),
    );
    fixture = TestBed.createComponent(SearchPageComponent);
    component = fixture.componentInstance;
    initAndFlush();
    component.includeCompletedForm.setValue(true);
    tick(150);
    typeAndFlush('Old');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].isArchiveTask).toBe(true);
  }));

  describe('Completed and archived matches hidden by default', () => {
    let hasHidden: boolean | undefined;

    const initWithArchive = (archive: Task[]): void => {
      taskArchiveOrchestrator.getArchivedTasks.and.returnValue(Promise.resolve(archive));
      fixture = TestBed.createComponent(SearchPageComponent);
      component = fixture.componentInstance;
      initAndFlush();
      hasHidden = undefined;
      component.hasHiddenCompleted$.subscribe((v) => (hasHidden = v));
    };

    it('are flagged when only an archived task matches, so "no results" is not a dead end', fakeAsync(() => {
      initWithArchive([createTask({ id: 'archived', title: 'Dentist x-rays' })]);
      typeAndFlush('dentist');
      expect(latestResults).toEqual([]);
      expect(hasHidden).toBe(true);
    }));

    it('are shown and no longer flagged once the option is ticked', fakeAsync(() => {
      allTasks$.next([createTask({ id: 'done', title: 'Dentist bill', isDone: true })]);
      initWithArchive([createTask({ id: 'archived', title: 'Dentist x-rays' })]);
      typeAndFlush('dentist');
      component.includeCompletedForm.setValue(true);
      tick(150);
      expect(latestResults.map((item) => item.id)).toEqual(['done', 'archived']);
      expect(hasHidden).toBe(false);
    }));

    it('are not flagged without a search term or when only other done tasks exist', fakeAsync(() => {
      allTasks$.next([
        createTask({ id: 'open', title: 'Dentist call', isDone: false }),
        createTask({ id: 'done', title: 'Unrelated', isDone: true }),
      ]);
      initWithArchive([]);
      typeAndFlush('  ');
      expect(hasHidden).toBe(false);
      typeAndFlush('dentist');
      expect(hasHidden).toBe(false);
    }));
  });

  describe('Recently deleted tasks (#2778)', () => {
    const deletedEntry = (
      task: Partial<Task>,
      subTasks: Task[] = [],
    ): RecentlyDeletedEntry => {
      const t = createTask(task);
      return { id: t.id, deletedAt: 1, task: t, subTasks };
    };

    it('scopes deleted tasks to the project where restoring will put them', fakeAsync(() => {
      projectList$.next([
        createProject({ id: 'proj-1' }),
        createProject({ id: 'INBOX_PROJECT', title: 'Inbox' }),
      ]);
      deletedEntries = [
        deletedEntry({ id: 'local', title: 'Lost Report', projectId: 'proj-1' }),
        deletedEntry({ id: 'orphan', title: 'Lost Report', projectId: 'removed' }),
      ];
      projectParams$.next(convertToParamMap({ projectId: 'proj-1' }));
      initAndFlush();
      typeAndFlush('lost');
      expect(latestResults.map((item) => item.id)).toEqual(['local']);
      projectParams$.next(convertToParamMap({ projectId: 'INBOX_PROJECT' }));
      tick(150);
      expect(latestResults.map((item) => item.id)).toEqual(['orphan']);
    }));

    it('are found without "include completed", marked as deleted', fakeAsync(() => {
      deletedEntries = [deletedEntry({ id: 'gone', title: 'Lost Report' })];
      initAndFlush();
      typeAndFlush('lost');
      expect(latestResults.map((r) => r.id)).toEqual(['gone']);
      expect(latestResults[0].deletedEntry).toBeTruthy();
    }));

    it('are not offered as hidden completed matches', fakeAsync(() => {
      deletedEntries = [deletedEntry({ id: 'gone', title: 'Lost Report', isDone: true })];
      initAndFlush();
      let hasHidden: boolean | undefined;
      component.hasHiddenCompleted$.subscribe((v) => (hasHidden = v));
      typeAndFlush('lost');
      expect(latestResults.map((r) => r.id)).toEqual(['gone']);
      expect(hasHidden).toBe(false);
    }));

    it('are found by a subtask title', fakeAsync(() => {
      deletedEntries = [
        deletedEntry({ id: 'gone', title: 'Parent' }, [
          createTask({ id: 'sub', title: 'Hidden Child', parentId: 'gone' }),
        ]),
      ];
      initAndFlush();
      typeAndFlush('hidden child');
      expect(latestResults.map((r) => r.id)).toEqual(['gone']);
    }));

    it('are not listed once the task is live again', fakeAsync(() => {
      allTasks$.next([createTask({ id: 'back', title: 'Back Again' })]);
      deletedEntries = [deletedEntry({ id: 'back', title: 'Back Again' })];
      initAndFlush();
      typeAndFlush('back');
      expect(latestResults.length).toBe(1);
      expect(latestResults[0].deletedEntry).toBeFalsy();
    }));

    it('selecting one restores it and then navigates to it', fakeAsync(() => {
      const entry = deletedEntry({ id: 'gone', title: 'Lost Report' });
      deletedEntries = [entry];
      const calls: string[] = [];
      recentlyDeletedSpy.restore.and.callFake(async () => {
        calls.push('restore');
      });
      navigateToTaskServiceSpy.navigate.and.callFake(async () => {
        calls.push('navigate');
        return true;
      });
      initAndFlush();
      typeAndFlush('lost');

      component.navigateToItem(latestResults[0]);
      tick();

      expect(recentlyDeletedSpy.restore).toHaveBeenCalledOnceWith(entry);
      expect(navigateToTaskServiceSpy.navigate).toHaveBeenCalledWith('gone', false, {
        isFromSearch: true,
      });
      expect(calls).toEqual(['restore', 'navigate']);
    }));

    it('the Restore button does not also trigger the row', fakeAsync(() => {
      deletedEntries = [deletedEntry({ id: 'gone', title: 'Lost Report' })];
      initAndFlush();
      typeAndFlush('lost');
      const event = jasmine.createSpyObj<MouseEvent>('MouseEvent', ['stopPropagation']);

      void component.restoreDeletedItem(latestResults[0], event);
      tick();

      expect(event.stopPropagation).toHaveBeenCalled();
      expect(recentlyDeletedSpy.restore).toHaveBeenCalledTimes(1);
    }));

    it('a stale row whose task is live again just navigates', fakeAsync(() => {
      deletedEntries = [deletedEntry({ id: 'gone', title: 'Lost Report' })];
      initAndFlush();
      typeAndFlush('lost');
      const staleItem = latestResults[0];
      // Restored elsewhere (e.g. by sync) before the click lands.
      allTasks$.next([createTask({ id: 'gone', title: 'Lost Report' })]);
      tick(150);

      void component.restoreDeletedItem(staleItem);
      tick();

      expect(recentlyDeletedSpy.restore).not.toHaveBeenCalled();
      expect(navigateToTaskServiceSpy.navigate).toHaveBeenCalledWith('gone', false, {
        isFromSearch: true,
      });
    }));

    it('keep a few result slots even when live matches fill the limit', fakeAsync(() => {
      allTasks$.next(
        Array.from({ length: 60 }, (_, i) =>
          createTask({ id: `live${i}`, title: `Meeting ${i}` }),
        ),
      );
      deletedEntries = [deletedEntry({ id: 'gone', title: 'Meeting prep' })];
      initAndFlush();
      typeAndFlush('meeting');

      expect(latestResults.length).toBe(50);
      expect(latestResults.some((r) => r.id === 'gone' && !!r.deletedEntry)).toBeTrue();
    }));
  });

  it('should call NavigateToTaskService.navigate on navigateToItem', () => {
    const item = {
      id: 'nav-1',
      isArchiveTask: true,
    } as SearchItem;
    component.navigateToItem(item);
    // The search flag is what earns the revealed row its attention highlight —
    // no other caller of navigate() sets it. (#5476)
    expect(navigateToTaskServiceSpy.navigate).toHaveBeenCalledWith('nav-1', true, {
      isFromSearch: true,
    });
  });

  it('should reset form value on clearSearch', fakeAsync(() => {
    initAndFlush();
    component.searchForm.setValue('something');
    component.clearSearch();
    expect(component.searchForm.value).toBe('');
  }));

  it('should handle missing parent gracefully', fakeAsync(() => {
    // Child references a parent that is NOT in the tasks array
    const child = createTask({
      id: 'orphan-1',
      title: 'Orphan Child',
      parentId: 'nonexistent-parent',
      tagIds: ['tag-1'],
    });
    allTasks$.next([child]);
    initAndFlush();
    typeAndFlush('Orphan');
    expect(latestResults.length).toBe(1);
    // Should fall back to own tagIds instead of crashing
    expect(latestResults[0].tagId).toBe('tag-1');
    expect(latestResults[0].parentTitle).toBeNull();
  }));

  it('should handle missing context gracefully with fallback icon', fakeAsync(() => {
    // Task references a project that doesn't exist
    allTasks$.next([
      createTask({
        id: 't1',
        title: 'Lost Task',
        projectId: 'nonexistent-project',
      }),
    ]);
    projectList$.next([]);
    initAndFlush();
    typeAndFlush('Lost');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].ctx.icon).toBe('help_outline');
  }));

  it('should not crash when task.tagIds is undefined', fakeAsync(() => {
    allTasks$.next([
      createTask({ id: 't1', title: 'No Tags Task', tagIds: undefined as any }),
    ]);
    initAndFlush();
    typeAndFlush('No Tags');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].tagId).toBeUndefined();
  }));

  it('should not crash when parent.tagIds is undefined', fakeAsync(() => {
    // Robustness: parent.tagIds undefined must not crash the chip resolution.
    // With #7756 the child's own tags win when present, so the child gets its
    // own tag here. The no-crash guarantee comes from the optional chaining on
    // the fallback path (parent?.tagIds?.[0]).
    const parent = createTask({
      id: 'parent-1',
      title: 'Parent',
      tagIds: undefined as any,
    });
    const child = createTask({
      id: 'child-1',
      title: 'Child Bad Parent',
      parentId: 'parent-1',
      tagIds: ['tag-1'],
    });
    allTasks$.next([parent, child]);
    initAndFlush();
    typeAndFlush('Child Bad');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].tagId).toBe('tag-1');
  }));

  it('should not crash when both task.tagIds and parent.tagIds are undefined', fakeAsync(() => {
    const parent = createTask({
      id: 'parent-1',
      title: 'Parent',
      tagIds: undefined as any,
    });
    const child = createTask({
      id: 'child-1',
      title: 'Child No Tags',
      parentId: 'parent-1',
      tagIds: undefined as any,
    });
    allTasks$.next([parent, child]);
    initAndFlush();
    typeAndFlush('Child No');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].tagId).toBeUndefined();
  }));

  // --- Optimization-specific tests ---

  it('should include searchText on SearchItem (pre-computed lowercase)', fakeAsync(() => {
    allTasks$.next([createTask({ id: 't1', title: 'Hello World', notes: 'Some Notes' })]);
    initAndFlush();
    typeAndFlush('hello');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].searchText).toBeDefined();
    expect(latestResults[0].searchText).toContain('hello world');
    expect(latestResults[0].searchText).toContain('some notes');
  }));

  it('should find notes by content (case-insensitive)', fakeAsync(() => {
    notes$.next([
      {
        id: 'n1',
        content: 'Check out this important note\nSecond line',
        created: 1000,
      } as any,
    ]);
    initAndFlush();
    typeAndFlush('IMPORTANT');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].id).toBe('n1');
    expect(latestResults[0].title).toBe('Check out this important note');
    expect(latestResults[0].isNote).toBe(true);
  }));

  it('should navigate to note correctly in navigateToItem', fakeAsync(() => {
    const item = {
      id: 'n1',
      isNote: true,
      projectId: 'proj-1',
    } as SearchItem;
    component.navigateToItem(item);
    tick();
    expect(routerSpy.navigate).toHaveBeenCalledWith(['/project/proj-1/tasks'], {
      queryParams: { focusItem: 'n1' },
    });
    expect(layoutServiceSpy.toggleNotes).toHaveBeenCalled();
  }));

  it('should navigate to Today notes correctly in navigateToItem when projectId is null', fakeAsync(() => {
    const item = {
      id: 'n2',
      isNote: true,
      projectId: null,
    } as SearchItem;
    component.navigateToItem(item);
    tick();
    expect(routerSpy.navigate).toHaveBeenCalledWith(['/tag/TODAY/tasks'], {
      queryParams: { focusItem: 'n2' },
    });
    expect(layoutServiceSpy.toggleNotes).toHaveBeenCalled();
  }));

  it('should include full folder path in context tag title for task', fakeAsync(() => {
    projectFolderMapSignal.set(new Map([['proj-1', 'Folder 1 › Subfolder A']]));
    projectList$.next([createProject({ id: 'proj-1', title: 'My Project' })]);
    allTasks$.next([createTask({ id: 't1', title: 'Folder Task', projectId: 'proj-1' })]);
    initAndFlush();
    typeAndFlush('Folder');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].ctx.title).toBe('Folder 1 > Subfolder A > My Project');
  }));

  it('should include full folder path in context tag title for note', fakeAsync(() => {
    projectFolderMapSignal.set(new Map([['proj-1', 'Folder 1 › Subfolder A']]));
    projectList$.next([createProject({ id: 'proj-1', title: 'My Project' })]);
    notes$.next([
      {
        id: 'n1',
        content: 'Folder Note Content',
        projectId: 'proj-1',
        created: 1000,
      } as any,
    ]);
    initAndFlush();
    typeAndFlush('Folder Note');
    expect(latestResults.length).toBe(1);
    expect(latestResults[0].ctx.title).toBe('Folder 1 > Subfolder A > My Project');
  }));

  it('should update folder path reactively when projectFolderMap changes after init', fakeAsync(() => {
    projectList$.next([createProject({ id: 'proj-1', title: 'My Project' })]);
    allTasks$.next([createTask({ id: 't1', title: 'Folder Task', projectId: 'proj-1' })]);
    initAndFlush();
    typeAndFlush('Folder');
    expect(latestResults[0].ctx.title).toBe('My Project');

    projectFolderMapSignal.set(new Map([['proj-1', 'Folder 1 › Subfolder A']]));
    fixture.detectChanges();
    tick(150); // combineLatest debounce
    expect(latestResults[0].ctx.title).toBe('Folder 1 > Subfolder A > My Project');
  }));

  // --- Projects and tags as results (#10223) ---

  it('should find a project by its title and mark it isProject', fakeAsync(() => {
    projectList$.next([createProject({ id: 'proj-x', title: 'Marketing' })]);
    initAndFlush();
    typeAndFlush('Marketing');
    const projectItem = latestResults.find((r) => r.id === 'proj-x');
    expect(projectItem).toBeDefined();
    expect(projectItem?.isProject).toBe(true);
    expect(projectItem?.title).toBe('Marketing');
  }));

  it('should find a tag by its title and mark it isTag', fakeAsync(() => {
    tags$.next([createTag({ id: 'tag-x', title: 'Urgent' })]);
    initAndFlush();
    typeAndFlush('Urgent');
    const tagItem = latestResults.find((r) => r.id === 'tag-x');
    expect(tagItem).toBeDefined();
    expect(tagItem?.isTag).toBe(true);
    expect(tagItem?.title).toBe('Urgent');
  }));

  it('should show projects and tags even when completed/archived are not included', fakeAsync(() => {
    projectList$.next([createProject({ id: 'proj-x', title: 'Zephyr' })]);
    tags$.next([createTag({ id: 'tag-x', title: 'Zephyr' })]);
    initAndFlush();
    // includeCompleted stays false (the default)
    typeAndFlush('Zephyr');
    const ids = latestResults.map((r) => r.id);
    expect(ids).toContain('proj-x');
    expect(ids).toContain('tag-x');
  }));

  it('should navigate to the project task list on navigateToItem', () => {
    component.navigateToItem({ id: 'proj-x', isProject: true } as SearchItem);
    expect(routerSpy.navigate).toHaveBeenCalledWith(['/project/proj-x/tasks']);
  });

  it('should navigate to the tag task list on navigateToItem', () => {
    component.navigateToItem({ id: 'tag-x', isTag: true } as SearchItem);
    expect(routerSpy.navigate).toHaveBeenCalledWith(['/tag/tag-x/tasks']);
  });

  it('should update folder path reactively for ARCHIVED tasks when projectFolderMap changes after init', fakeAsync(() => {
    const archiveTask = createTask({
      id: 'archived-1',
      title: 'Old Task',
      projectId: 'proj-1',
    });
    taskArchiveOrchestrator.getArchivedTasks.and.returnValue(
      Promise.resolve([archiveTask]),
    );
    projectList$.next([createProject({ id: 'proj-1', title: 'My Project' })]);

    // Recreate component so the new archive promise is used
    fixture = TestBed.createComponent(SearchPageComponent);
    component = fixture.componentInstance;
    initAndFlush();
    component.includeCompletedForm.setValue(true);
    tick(150);
    typeAndFlush('Old');

    expect(latestResults.length).toBe(1);
    expect(latestResults[0].isArchiveTask).toBe(true);
    expect(latestResults[0].ctx.title).toBe('My Project');

    projectFolderMapSignal.set(new Map([['proj-1', 'Folder 1 › Subfolder A']]));
    fixture.detectChanges();
    tick(150); // combineLatest debounce
    expect(latestResults[0].ctx.title).toBe('Folder 1 > Subfolder A > My Project');
  }));
});
