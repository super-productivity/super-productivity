import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { Router } from '@angular/router';
import { MatDialog, MatDialogRef, MatDialogState } from '@angular/material/dialog';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { BehaviorSubject, of } from 'rxjs';
import { DialogViewArchivedTaskComponent } from '../../tasks/dialog-view-archived-task/dialog-view-archived-task.component';
import { SearchItemRow, SearchPanelComponent, SearchRow } from './search-panel.component';
import { GlobalConfigService } from '../../config/global-config.service';
import { TaskService } from '../../tasks/task.service';
import { TaskArchiveOrchestratorService } from '../../tasks/task-archive-orchestrator.service';
import { RecentlyDeletedService } from '../../tasks/recently-deleted/recently-deleted.service';
import { RecentlyDeletedEntry } from '../../tasks/recently-deleted/recently-deleted.util';
import { NoteService } from '../../note/note.service';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { NavigateToTaskService } from '../../../core-ui/navigate-to-task/navigate-to-task.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { selectTodayStr } from '../../../root-store/app-state/app-state.selectors';
import { selectRepeatCfgIdsWithUndoneInstance } from '../../tasks/store/task.selectors';
import { selectActiveTaskRepeatCfgs } from '../../task-repeat-cfg/store/task-repeat-cfg.selectors';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { DEFAULT_TASK_REPEAT_CFG } from '../../task-repeat-cfg/task-repeat-cfg.model';
import { DialogEditTaskRepeatCfgComponent } from '../../task-repeat-cfg/dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';
import { Task } from '../../tasks/task.model';
import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { Note } from '../../note/note.model';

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
  ({ id: 'proj-1', title: 'Test Project', icon: 'list', ...overrides }) as Project;

const createTag = (overrides: Partial<Tag> = {}): Tag =>
  ({ id: 'tag-1', title: 'Test Tag', icon: 'label', color: '#fff', ...overrides }) as Tag;

const deletedEntry = (
  task: Partial<Task>,
  subTasks: Task[] = [],
): RecentlyDeletedEntry => {
  const t = createTask(task);
  return { id: t.id, deletedAt: 1, task: t, subTasks };
};

describe('SearchPanelComponent', () => {
  let fixture: ComponentFixture<SearchPanelComponent>;
  let component: SearchPanelComponent;

  let allTasks$: BehaviorSubject<Task[]>;
  let archivedTasks: Task[];
  let projectList$: BehaviorSubject<Project[]>;
  let archivedProjects$: BehaviorSubject<Project[]>;
  let tags$: BehaviorSubject<Tag[]>;
  let notes$: BehaviorSubject<Note[]>;
  let projectFolderMap: WritableSignal<Map<string, string>>;
  let deletedEntries: RecentlyDeletedEntry[];

  let dialogRef: jasmine.SpyObj<MatDialogRef<SearchPanelComponent>>;
  let navigateToTask: jasmine.SpyObj<NavigateToTaskService>;
  let router: jasmine.SpyObj<Router>;
  let layoutService: jasmine.SpyObj<LayoutService>;
  let recentlyDeleted: jasmine.SpyObj<RecentlyDeletedService>;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let archive: jasmine.SpyObj<TaskArchiveOrchestratorService>;

  beforeEach(async () => {
    allTasks$ = new BehaviorSubject<Task[]>([]);
    archivedTasks = [];
    projectList$ = new BehaviorSubject<Project[]>([createProject()]);
    archivedProjects$ = new BehaviorSubject<Project[]>([]);
    tags$ = new BehaviorSubject<Tag[]>([createTag()]);
    notes$ = new BehaviorSubject<Note[]>([]);
    projectFolderMap = signal(new Map());
    deletedEntries = [];

    dialogRef = jasmine.createSpyObj('MatDialogRef', ['close', 'getState']);
    dialogRef.getState.and.returnValue(MatDialogState.OPEN);
    matDialog = jasmine.createSpyObj('MatDialog', ['open']);
    matDialog.open.and.returnValue({
      afterClosed: () => of(undefined),
    } as ReturnType<MatDialog['open']>);
    navigateToTask = jasmine.createSpyObj('NavigateToTaskService', ['navigate']);
    navigateToTask.navigate.and.resolveTo(true);
    router = jasmine.createSpyObj('Router', ['navigate'], { url: '/tag/TODAY/tasks' });
    router.navigate.and.resolveTo(true);
    layoutService = jasmine.createSpyObj('LayoutService', ['toggleNotes'], {
      isShowNotes: signal(false),
      isXs: signal(false),
    });
    recentlyDeleted = jasmine.createSpyObj('RecentlyDeletedService', [
      'getEntries',
      'restore',
    ]);
    recentlyDeleted.getEntries.and.callFake(() => Promise.resolve(deletedEntries));
    recentlyDeleted.restore.and.resolveTo();
    archive = jasmine.createSpyObj('TaskArchiveOrchestratorService', [
      'getArchivedTasks',
      'getByIdFromEverywhere',
    ]);
    archive.getArchivedTasks.and.callFake(() => Promise.resolve(archivedTasks));

    await TestBed.configureTestingModule({
      imports: [SearchPanelComponent],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [
            { selector: selectActiveTaskRepeatCfgs, value: [] },
            { selector: selectRepeatCfgIdsWithUndoneInstance, value: [] },
            { selector: selectTodayStr, value: '2026-12-10' },
          ],
        }),
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: (): string => 'en-US',
            textLocale: (): string => 'en-US',
          },
        },
        { provide: MatDialogRef, useValue: dialogRef },
        { provide: MatDialog, useValue: matDialog },
        { provide: Router, useValue: router },
        { provide: LayoutService, useValue: layoutService },
        { provide: NavigateToTaskService, useValue: navigateToTask },
        { provide: TaskService, useValue: { allTasks$ } },
        { provide: GlobalConfigService, useValue: { cfg: signal(undefined) } },
        { provide: TaskArchiveOrchestratorService, useValue: archive },
        { provide: RecentlyDeletedService, useValue: recentlyDeleted },
        { provide: NoteService, useValue: { notes$ } },
        {
          provide: ProjectService,
          useValue: { list$: projectList$, archived$: archivedProjects$ },
        },
        { provide: TagService, useValue: { tags$ } },
        {
          provide: MenuTreeService,
          useValue: { projectFolderMap, tagFolderMap: signal(new Map()) },
        },
      ],
    })
      // Rendering is covered by the E2E tests; the pipes need the full app.
      .overrideComponent(SearchPanelComponent, { set: { template: '' } })
      .compileComponents();
  });

  /** Created after the data is arranged: the archive is read on creation. */
  const create = (): void => {
    fixture = TestBed.createComponent(SearchPanelComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
    tick();
  };

  const type = (text: string): void => {
    component.queryText.set(text);
    tick();
  };

  const itemRows = (): SearchItemRow[] =>
    component.rows().filter((row): row is SearchItemRow => row.type === 'item');

  const ids = (): string[] => itemRows().map((row) => row.item.id);

  const doneToggle = (): SearchRow | undefined =>
    component.rows().find((row) => row.type === 'doneToggle');

  const key = (k: string): KeyboardEvent =>
    new KeyboardEvent('keydown', { key: k, cancelable: true });

  it('shows nothing for an empty or blank query', fakeAsync(() => {
    allTasks$.next([createTask({ title: 'Buy groceries' })]);
    create();
    expect(component.rows()).toEqual([]);
    expect(component.isQueryEmpty()).toBeTrue();
    type('   ');
    expect(component.rows()).toEqual([]);
  }));

  it('finds a task without accents and in any word order (#11649)', fakeAsync(() => {
    allTasks$.next([createTask({ id: 't1', title: 'Réunion budget' })]);
    create();
    type('budget reunion');
    expect(ids()).toEqual(['t1']);
    expect(
      itemRows()[0]
        .title.filter((s) => s.isMatch)
        .map((s) => s.text),
    ).toEqual(['Réunion', 'budget']);
  }));

  it('shows a snippet for a match in the notes only (#7076)', fakeAsync(() => {
    allTasks$.next([
      createTask({ id: 't1', title: 'Weekly sync', notes: 'Ask Bob about the report' }),
    ]);
    create();
    type('bob');
    expect(ids()).toEqual(['t1']);
    expect(itemRows()[0].snippet?.find((s) => s.isMatch)?.text).toBe('Bob');
  }));

  it('builds the breadcrumb from the folder path, project and parent', fakeAsync(() => {
    projectList$.next([createProject({ id: 'proj-1', title: 'My Project' })]);
    projectFolderMap.set(new Map([['proj-1', 'Work']]));
    allTasks$.next([
      createTask({ id: 'p', title: 'Parent', projectId: 'proj-1' }),
      createTask({ id: 'c', title: 'Child step', parentId: 'p', projectId: 'proj-1' }),
    ]);
    create();
    type('child');
    expect(itemRows()[0].breadcrumb).toBe('Work › My Project › Parent');
  }));

  it('updates the breadcrumb of archived tasks when folders change', fakeAsync(() => {
    projectList$.next([createProject({ id: 'proj-1', title: 'My Project' })]);
    archivedTasks = [
      createTask({ id: 'a1', title: 'Old task', projectId: 'proj-1', isDone: true }),
    ];
    create();
    type('old');
    expect(itemRows()[0].breadcrumb).toBe('My Project');
    projectFolderMap.set(new Map([['proj-1', 'Work']]));
    fixture.detectChanges();
    tick();
    expect(itemRows()[0].breadcrumb).toBe('Work › My Project');
  }));

  it('finds a recurring task between two copies and opens its settings', fakeAsync(() => {
    const repeatCfg = {
      ...DEFAULT_TASK_REPEAT_CFG,
      id: 'cfg',
      title: 'Tax return',
      tagIds: ['tag-1'],
      repeatCycle: 'DAILY' as const,
      startDate: getDbDateStr(),
    };
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const store = TestBed.inject(MockStore);
    store.overrideSelector(selectActiveTaskRepeatCfgs, [repeatCfg]);
    allTasks$.next([
      createTask({ id: 'done', title: 'Tax return', isDone: true, repeatCfgId: 'cfg' }),
    ]);
    create();
    type('tax');
    expect(ids()).toEqual(['cfg']);
    expect(itemRows()[0].isLiveTask).toBeFalse();
    expect(doneToggle()).toEqual(jasmine.objectContaining({ count: 1 }));

    component.onKeydown(key('Enter'));
    tick();
    expect(dialogRef.close).toHaveBeenCalledWith(true);
    expect(matDialog.open).toHaveBeenCalledWith(
      DialogEditTaskRepeatCfgComponent,
      jasmine.objectContaining({
        data: { repeatCfg, targetDate: getDbDateStr(tomorrow) },
      }),
    );
    expect(navigateToTask.navigate).not.toHaveBeenCalled();
  }));

  it('names the archived project of a found task and note, but does not list it', fakeAsync(() => {
    archivedProjects$.next([
      createProject({ id: 'old', title: 'Old trip', isArchived: true }),
    ]);
    allTasks$.next([createTask({ id: 'open', title: 'Trip map', projectId: 'old' })]);
    notes$.next([{ id: 'note', content: 'Trip costs', projectId: 'old' } as Note]);
    archivedTasks = [
      createTask({ id: 'done', title: 'Trip hotel', projectId: 'old', isDone: true }),
    ];
    create();
    type('trip');
    // Past the two open results, on the divider: shows done work.
    component.onKeydown(key('ArrowDown'));
    component.onKeydown(key('ArrowDown'));
    component.onKeydown(key('Enter'));
    tick();

    const breadcrumbs = Object.fromEntries(
      itemRows().map((row) => [row.item.id, row.breadcrumb]),
    );
    expect(breadcrumbs).toEqual({
      open: 'Old trip',
      note: 'Old trip',
      done: 'Old trip',
    });
  }));

  describe('done and archived work', () => {
    it('stays behind a collapsed divider with an exact count', fakeAsync(() => {
      allTasks$.next([
        createTask({ id: 'open', title: 'Report draft' }),
        createTask({ id: 'done', title: 'Report final', isDone: true }),
      ]);
      archivedTasks = [createTask({ id: 'old', title: 'Report 2025', isDone: true })];
      create();
      type('report');
      expect(ids()).toEqual(['open']);
      expect(doneToggle()).toEqual(
        jasmine.objectContaining({ count: 2, isExpanded: false }),
      );
    }));

    it('opens by itself when nothing else matches', fakeAsync(() => {
      allTasks$.next([createTask({ id: 'done', title: 'Tax return', isDone: true })]);
      create();
      type('tax');
      expect(ids()).toEqual(['done']);
      expect(doneToggle()).toEqual(jasmine.objectContaining({ isExpanded: true }));
      // The first result is active, not the divider.
      expect(component.activeIndex()).toBe(1);
    }));

    it('expands with Enter on the divider, and collapses again', fakeAsync(() => {
      allTasks$.next([
        createTask({ id: 'open', title: 'Report draft' }),
        createTask({ id: 'done', title: 'Report final', isDone: true }),
      ]);
      create();
      type('report');
      component.onKeydown(key('ArrowDown'));
      expect(component.rows()[component.activeIndex()].type).toBe('doneToggle');

      component.onKeydown(key('Enter'));
      tick();
      expect(ids()).toEqual(['open', 'done']);
      expect(component.rows()[component.activeIndex()].type).toBe('doneToggle');
      expect(dialogRef.close).not.toHaveBeenCalled();

      component.onKeydown(key('Enter'));
      tick();
      expect(ids()).toEqual(['open']);
    }));

    it('collapses again for a new query', fakeAsync(() => {
      allTasks$.next([
        createTask({ id: 'open', title: 'Report draft' }),
        createTask({ id: 'done', title: 'Report final', isDone: true }),
      ]);
      create();
      type('report');
      void component.selectRow(doneToggle()!);
      tick();
      expect(ids()).toEqual(['open', 'done']);
      type('report d');
      expect(ids()).toEqual(['open']);
    }));

    it('lists archived tasks once the archive has loaded', fakeAsync(() => {
      archivedTasks = [createTask({ id: 'old', title: 'Archived thing', isDone: true })];
      create();
      type('archived');
      expect(ids()).toEqual(['old']);
      expect(itemRows()[0].item.isArchiveTask).toBeTrue();
    }));
  });

  describe('keyboard', () => {
    beforeEach(() => {
      allTasks$.next([
        createTask({ id: 'a', title: 'Alpha one', modified: 3 }),
        createTask({ id: 'b', title: 'Alpha two', modified: 2 }),
      ]);
    });

    it('makes the first result active as you type, and moves with the arrows', fakeAsync(() => {
      create();
      type('alpha');
      expect(component.activeIndex()).toBe(0);
      component.onKeydown(key('ArrowDown'));
      expect(component.activeIndex()).toBe(1);
      component.onKeydown(key('ArrowDown'));
      expect(component.activeIndex()).toBe(0);
      component.onKeydown(key('ArrowUp'));
      expect(component.activeIndex()).toBe(1);
      expect(component.activeRowId()).toBe(component.getRowId(component.rows()[1]));
    }));

    it('keeps the active row when only the data changes', fakeAsync(() => {
      create();
      type('alpha');
      component.onKeydown(key('ArrowDown'));
      allTasks$.next([
        createTask({ id: 'new', title: 'Alpha new', modified: 9 }),
        ...allTasks$.value,
      ]);
      tick();
      expect(ids()).toEqual(['new', 'a', 'b']);
      expect(component.activeIndex()).toBe(2);
    }));

    it('goes to the active task with Enter, and closes as navigating', fakeAsync(() => {
      create();
      type('alpha');
      component.onKeydown(key('ArrowDown'));
      const enter = key('Enter');
      component.onKeydown(enter);
      tick();
      expect(enter.defaultPrevented).toBeTrue();
      expect(dialogRef.close).toHaveBeenCalledWith(true);
      // The search flag earns the revealed row its highlight (#5476).
      expect(navigateToTask.navigate).toHaveBeenCalledWith('b', false, {
        isFromSearch: true,
      });
    }));

    it('ignores the Enter that commits an IME candidate', fakeAsync(() => {
      create();
      type('alpha');
      const enter = new KeyboardEvent('keydown', {
        key: 'Enter',
        keyCode: 229,
        cancelable: true,
      });
      component.onKeydown(enter);
      tick();
      expect(enter.defaultPrevented).toBeFalse();
      expect(dialogRef.close).not.toHaveBeenCalled();
    }));

    it('gives the active row a new id when the top result changes', fakeAsync(() => {
      create();
      type('alpha o');
      const firstId = component.activeRowId();
      type('alpha t');
      expect(component.activeRowId()).not.toBe(firstId);
    }));
  });

  describe('going there', () => {
    it('opens a project or a tag (#10223)', fakeAsync(() => {
      projectList$.next([createProject({ id: 'proj-x', title: 'Marketing' })]);
      tags$.next([createTag({ id: 'tag-x', title: 'Market day' })]);
      create();
      type('market');
      const goTo = itemRows().filter((row) => row.section === 'goTo');
      expect(goTo.map((row) => row.item.id)).toEqual(['proj-x', 'tag-x']);

      void component.selectRow(goTo[0]);
      tick();
      expect(router.navigate).toHaveBeenCalledWith(['/project/proj-x/tasks']);
      void component.selectRow(goTo[1]);
      tick();
      expect(router.navigate).toHaveBeenCalledWith(['/tag/tag-x/tasks']);
    }));

    it('opens a note in its project, with the notes panel shown', fakeAsync(() => {
      notes$.next([
        { id: 'n1', content: 'Packing list', projectId: 'proj-1', created: 1 } as Note,
        { id: 'n2', content: 'Packing tips', created: 1 } as Note,
      ]);
      create();
      type('packing');
      const [inProject, inToday] = itemRows();
      void component.selectRow(inProject);
      tick();
      expect(router.navigate).toHaveBeenCalledWith(['/project/proj-1/tasks'], {
        queryParams: { focusItem: 'n1' },
      });
      void component.selectRow(inToday);
      tick();
      expect(router.navigate).toHaveBeenCalledWith(['/tag/TODAY/tasks'], {
        queryParams: { focusItem: 'n2' },
      });
      expect(layoutService.toggleNotes).toHaveBeenCalled();
    }));

    it('opens an archived task in the archive', fakeAsync(() => {
      archivedTasks = [createTask({ id: 'old', title: 'Archived thing', isDone: true })];
      create();
      type('archived');
      void component.selectRow(itemRows()[0]);
      tick();
      expect(navigateToTask.navigate).toHaveBeenCalledWith('old', true, {
        isFromSearch: true,
      });
    }));

    it('closes as not navigating for the project already open behind', fakeAsync(() => {
      (
        Object.getOwnPropertyDescriptor(router, 'url')!.get as jasmine.Spy
      ).and.returnValue('/project/proj-x/tasks');
      projectList$.next([createProject({ id: 'proj-x', title: 'Marketing' })]);
      create();
      type('market');
      void component.selectRow(itemRows()[0]);
      tick();
      // Not navigating: focus goes back to where it was.
      expect(dialogRef.close).toHaveBeenCalledWith(false);
      expect(router.navigate).not.toHaveBeenCalled();
    }));

    it('opens the details of an archived task with Shift+Enter', fakeAsync(() => {
      const old = createTask({ id: 'old', title: 'Archived thing', isDone: true });
      archivedTasks = [old];
      archive.getByIdFromEverywhere.and.resolveTo(old);
      create();
      type('archived');
      const shiftEnter = new KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        cancelable: true,
      });
      component.onKeydown(shiftEnter);
      component.onKeydown(shiftEnter);
      tick();
      expect(matDialog.open).toHaveBeenCalledOnceWith(
        DialogViewArchivedTaskComponent,
        jasmine.objectContaining({ data: { task: old } }),
      );
      expect(navigateToTask.navigate).not.toHaveBeenCalled();
      expect(dialogRef.close).not.toHaveBeenCalled();
    }));

    it('does not open archived task details once the panel has closed', fakeAsync(() => {
      const old = createTask({ id: 'old', title: 'Archived thing', isDone: true });
      archivedTasks = [old];
      archive.getByIdFromEverywhere.and.resolveTo(old);
      create();
      type('archived');
      dialogRef.getState.and.returnValue(MatDialogState.CLOSED);
      void component.viewArchivedTaskDetails(itemRows()[0].item);
      tick();
      expect(matDialog.open).not.toHaveBeenCalled();
    }));

    it('closes without navigating on close()', fakeAsync(() => {
      create();
      component.close();
      expect(dialogRef.close).toHaveBeenCalledWith(false);
    }));
  });

  describe('recently deleted tasks (#2778)', () => {
    it('are found among the open results, also by a subtask title', fakeAsync(() => {
      deletedEntries = [
        deletedEntry({ id: 'gone', title: 'Parent' }, [
          createTask({ id: 'sub', title: 'Hidden child', parentId: 'gone' }),
        ]),
      ];
      create();
      type('hidden child');
      expect(ids()).toEqual(['gone']);
      expect(itemRows()[0].section).toBe('open');
      expect(itemRows()[0].icon).toBe('delete_outline');
    }));

    it('selecting one restores it and then goes there', fakeAsync(() => {
      const entry = deletedEntry({ id: 'gone', title: 'Lost report' });
      deletedEntries = [entry];
      const calls: string[] = [];
      recentlyDeleted.restore.and.callFake(async () => {
        calls.push('restore');
      });
      navigateToTask.navigate.and.callFake(async () => {
        calls.push('navigate');
        return true;
      });
      create();
      type('lost');
      void component.selectRow(itemRows()[0]);
      tick();
      expect(recentlyDeleted.restore).toHaveBeenCalledOnceWith(entry);
      expect(navigateToTask.navigate).toHaveBeenCalledWith('gone', false, {
        isFromSearch: true,
      });
      expect(calls).toEqual(['restore', 'navigate']);
    }));

    it('a row whose task is live again only goes there', fakeAsync(() => {
      deletedEntries = [deletedEntry({ id: 'gone', title: 'Lost report' })];
      create();
      type('lost');
      const staleRow = itemRows()[0];
      // Restored elsewhere (e.g. by sync) before the pick.
      allTasks$.next([createTask({ id: 'gone', title: 'Lost report' })]);
      tick();
      void component.selectRow(staleRow);
      tick();
      expect(recentlyDeleted.restore).not.toHaveBeenCalled();
      expect(navigateToTask.navigate).toHaveBeenCalledWith('gone', false, {
        isFromSearch: true,
      });
    }));

    it('keep a few result slots when live matches fill the list', fakeAsync(() => {
      allTasks$.next(
        Array.from({ length: 60 }, (_, i) =>
          createTask({ id: `live${i}`, title: `Meeting ${i}` }),
        ),
      );
      deletedEntries = [deletedEntry({ id: 'gone', title: 'Meeting prep' })];
      create();
      type('meeting');
      expect(itemRows().length).toBe(50);
      expect(ids()).toContain('gone');
    }));
  });
  describe('scope (#11872, #7665)', () => {
    const setUrl = (url: string): void => {
      (
        Object.getOwnPropertyDescriptor(router, 'url')!.get as jasmine.Spy
      ).and.returnValue(url);
    };

    beforeEach(() => {
      projectList$.next([createProject({ id: 'proj-1', title: 'Work' })]);
      tags$.next([createTag({ id: 'tag-1', title: 'Home' })]);
      allTasks$.next([
        createTask({ id: 'w', title: 'Plan trip', projectId: 'proj-1', tagIds: [] }),
        createTask({
          id: 'h',
          title: 'Plan dinner',
          projectId: undefined,
          tagIds: ['tag-1'],
        }),
      ]);
    });

    it('searches everywhere by default, and offers the project open behind', fakeAsync(() => {
      setUrl('/project/proj-1/tasks');
      create();
      type('plan');
      expect(component.scope()).toBeNull();
      expect(component.contextScope()).toEqual(
        jasmine.objectContaining({ type: 'PROJECT', id: 'proj-1', title: 'Work' }),
      );
      expect(ids().sort()).toEqual(['h', 'w']);

      component.toggleScope();
      tick();
      expect(ids()).toEqual(['w']);
      component.toggleScope();
      tick();
      expect(ids().sort()).toEqual(['h', 'w']);
    }));

    it('offers no scope on Today', fakeAsync(() => {
      setUrl('/tag/TODAY/tasks');
      create();
      expect(component.contextScope()).toBeNull();
    }));

    it('narrows to the tag open behind', fakeAsync(() => {
      setUrl('/tag/tag-1/tasks');
      create();
      type('plan');
      component.toggleScope();
      tick();
      expect(component.scope()).toEqual(
        jasmine.objectContaining({ type: 'TAG', id: 'tag-1' }),
      );
      expect(ids()).toEqual(['h']);
    }));

    it('removes the scope with Backspace at the start of the input', fakeAsync(() => {
      setUrl('/project/proj-1/tasks');
      create();
      component.toggleScope();
      expect(component.scope()).not.toBeNull();
      const input = document.createElement('input');
      input.value = 'plan';
      input.setSelectionRange(0, 0);
      const backspace = new KeyboardEvent('keydown', {
        key: 'Backspace',
        cancelable: true,
      });
      Object.defineProperty(backspace, 'target', { value: input });

      component.onKeydown(backspace);

      expect(component.scope()).toBeNull();
      expect(backspace.defaultPrevented).toBeTrue();
    }));
  });
});
