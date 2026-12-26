import { Component, signal, viewChild } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { MatMenuTrigger } from '@angular/material/menu';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { firstValueFrom, Observable, of } from 'rxjs';
import { WorkContextMenuComponent } from './work-context-menu.component';
import { WorkContextService } from '../../features/work-context/work-context.service';
import { ProjectService } from '../../features/project/project.service';
import { TagService } from '../../features/tag/tag.service';
import { SnackService } from '../../core/snack/snack.service';
import { WorkContextMarkdownService } from '../../features/work-context/work-context-markdown.service';
import { ShareService } from '../../core/share/share.service';
import { Store } from '@ngrx/store';
import { provideTranslateService } from '@ngx-translate/core';
import { WorkContextType } from '../../features/work-context/work-context.model';
import { DialogCompleteResolveTasksComponent } from '../../features/project/dialog-complete-resolve-tasks/dialog-complete-resolve-tasks.component';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { DialogPromptComponent } from '../../ui/dialog-prompt/dialog-prompt.component';
import { DateService } from '../../core/date/date.service';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { Task } from '../../features/tasks/task.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { DialogProjectCompleteComponent } from '../../features/project/dialog-project-complete/dialog-project-complete.component';
import { PlainspaceShareService } from '../../features/issue/providers/plainspace/plainspace-share.service';
import { WorkContextAppearanceService } from '../../features/work-context/work-context-appearance/work-context-appearance.service';
import { BoardsService } from '../../features/boards/boards.service';
import { BoardCfg } from '../../features/boards/boards.model';
import { GlobalConfigService } from '../../features/config/global-config.service';

@Component({
  standalone: true,
  imports: [WorkContextMenuComponent, MatMenuTrigger],
  template: `
    <button [matMenuTriggerFor]="workContextMenu.menu()">open</button>
    <work-context-menu
      #workContextMenu
      [contextId]="contextId()"
      [contextType]="contextType()"
      [hasFilterItem]="hasFilterItem()"
      (filterItemClick)="filterItemClicks = filterItemClicks + 1"
    ></work-context-menu>
  `,
})
class HostComponent {
  readonly trigger = viewChild.required(MatMenuTrigger);
  readonly workContextMenu = viewChild.required(WorkContextMenuComponent);
  readonly contextId = signal('project-123');
  readonly contextType = signal(WorkContextType.PROJECT);
  readonly hasFilterItem = signal(false);
  filterItemClicks = 0;
}

describe('WorkContextMenuComponent', () => {
  let component: WorkContextMenuComponent;
  let host: HostComponent;
  let fixture: ComponentFixture<HostComponent>;
  let mockProjectService: jasmine.SpyObj<ProjectService>;
  let mockTagService: jasmine.SpyObj<TagService>;
  let mockWorkContextService: {
    activeWorkContextId: string | undefined;
    mainListTasks$: Observable<Partial<Task>[]>;
  };
  let mockStore: jasmine.SpyObj<Store>;
  let mockMatDialog: jasmine.SpyObj<MatDialog>;
  let mockPlainspaceShareService: jasmine.SpyObj<PlainspaceShareService>;
  let mockAppearanceService: jasmine.SpyObj<WorkContextAppearanceService>;
  let toggleProjectLink: jasmine.Spy;
  let resolveResult$: any;
  let confirmResult$: any;
  let promptResult$: any;
  let isSharedOnPlainspace$: any;
  let router: Router;
  const availableBoards = signal<BoardCfg[]>([]);
  const appFeatures = signal({ isBoardsEnabled: true });
  const logicalDoneOn = new Date(2026, 5, 5, 1, 0, 0).getTime();

  // The items render only into the open menu's overlay panel.
  const openMenu = (): void => {
    fixture.detectChanges();
    host.trigger().openMenu();
    fixture.detectChanges();
  };

  // Finds the open menu's item whose icon matches `iconName`.
  const menuButtonByIcon = (iconName: string): HTMLButtonElement | null => {
    const panel = document.getElementById(component.menu().panelId);
    const icon = Array.from(panel?.querySelectorAll('mat-icon') ?? []).find(
      (el) => el.textContent?.trim() === iconName,
    );
    return icon?.closest('button') ?? null;
  };

  beforeEach(() => {
    availableBoards.set([]);
    appFeatures.set({ isBoardsEnabled: true });
    toggleProjectLink = jasmine.createSpy('toggleProjectLink');

    mockProjectService = jasmine.createSpyObj('ProjectService', [
      'unarchive',
      'complete',
      'reopen',
      'getCompletionInfo',
      'moveTasksToInbox',
      'markTasksDone',
      'getByIdOnce$',
      'getByIdLive$',
      'update',
    ]);
    mockProjectService.getByIdOnce$.and.returnValue(
      of({ id: 'project-123', title: 'Demo project' } as any),
    );
    // Default: nothing unfinished → completion skips the resolve prompt.
    mockProjectService.getCompletionInfo.and.returnValue(
      Promise.resolve({
        topLevelTasks: [],
        allTasks: [],
        unfinishedTasks: [],
        topLevelTasksWithUnfinishedWork: [],
      }),
    );
    mockProjectService.moveTasksToInbox.and.returnValue(Promise.resolve());
    mockProjectService.markTasksDone.and.returnValue(Promise.resolve());
    mockProjectService.getByIdLive$.and.returnValue(
      of({ id: 'project-123', title: 'Demo project' } as any),
    );
    mockWorkContextService = { activeWorkContextId: undefined, mainListTasks$: of([]) };
    mockTagService = jasmine.createSpyObj('TagService', ['getTagById$', 'updateTag']);
    mockTagService.getTagById$.and.returnValue(
      of({ id: 'tag-1', title: 'Demo tag' } as any),
    );

    const mockShareService = jasmine.createSpyObj('ShareService', ['getShareSupport']);
    mockShareService.getShareSupport.and.returnValue(Promise.resolve('none'));

    mockPlainspaceShareService = jasmine.createSpyObj('PlainspaceShareService', [
      'shareProjectOnPlainspace',
      'inviteUrl$',
      'copyInviteUrl',
    ]);
    mockPlainspaceShareService.inviteUrl$.and.returnValue(of(null));
    mockPlainspaceShareService.copyInviteUrl.and.resolveTo();
    mockPlainspaceShareService.shareProjectOnPlainspace.and.returnValue(
      Promise.resolve('space-1'),
    );

    // Default: project not yet shared → the Collaborate action is visible.
    isSharedOnPlainspace$ = of(false);
    mockStore = jasmine.createSpyObj('Store', ['dispatch', 'select']);
    mockStore.select.and.callFake(() => isSharedOnPlainspace$);

    mockMatDialog = jasmine.createSpyObj('MatDialog', ['open']);
    resolveResult$ = of(undefined);
    confirmResult$ = of(true);
    promptResult$ = of(undefined);
    mockMatDialog.open.and.callFake((componentOrTemplateRef) => {
      if (componentOrTemplateRef === DialogPromptComponent) {
        return { afterClosed: () => promptResult$ } as MatDialogRef<unknown>;
      }
      if (componentOrTemplateRef === DialogCompleteResolveTasksComponent) {
        return { afterClosed: () => resolveResult$ } as MatDialogRef<unknown>;
      }
      if (componentOrTemplateRef === DialogConfirmComponent) {
        return { afterClosed: () => confirmResult$ } as MatDialogRef<unknown>;
      }
      return { afterClosed: () => of(undefined) } as MatDialogRef<unknown>;
    });

    mockAppearanceService = jasmine.createSpyObj<WorkContextAppearanceService>(
      'WorkContextAppearanceService',
      { open: Promise.resolve() },
    );

    TestBed.configureTestingModule({
      imports: [HostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideRouter([]),
        { provide: ProjectService, useValue: mockProjectService },
        { provide: WorkContextService, useValue: mockWorkContextService },
        { provide: SnackService, useValue: { open: () => {} } },
        { provide: MatDialog, useValue: mockMatDialog },
        { provide: TagService, useValue: mockTagService },
        { provide: WorkContextMarkdownService, useValue: {} },
        { provide: ShareService, useValue: mockShareService },
        { provide: Store, useValue: mockStore },
        { provide: WorkContextAppearanceService, useValue: mockAppearanceService },
        {
          provide: BoardsService,
          useValue: { boards: availableBoards, toggleProjectLink },
        },
        { provide: GlobalConfigService, useValue: { appFeatures } },
        {
          provide: PlainspaceShareService,
          useValue: mockPlainspaceShareService,
        },
        {
          provide: DateService,
          useValue: {
            getLogicalTodayDate: () => new Date(logicalDoneOn),
          },
        },
      ],
    });

    fixture = TestBed.createComponent(HostComponent);
    host = fixture.componentInstance;
    component = host.workContextMenu();
    // Set directly as well, for the tests that call methods without a change
    // detection run (which is what binds the host's values).
    component.contextId = host.contextId();
    component.contextTypeSet = host.contextType();
    router = TestBed.inject(Router);
    spyOn(router, 'navigateByUrl').and.returnValue(Promise.resolve(true));
    spyOn(router, 'navigate').and.returnValue(Promise.resolve(true));
  });

  describe('linked boards', () => {
    const board: BoardCfg = {
      id: 'board-1',
      title: 'Project Kanban',
      cols: 3,
      panels: [],
    };

    it('shows a quick link for a linked board and opens it', () => {
      availableBoards.set([
        { ...board, linkedProjectIds: ['project-123'] },
        { ...board, id: 'board-2', title: 'Other board' },
      ]);

      openMenu();
      const shortcut = menuButtonByIcon('view_kanban');
      expect(shortcut).not.toBeNull();
      shortcut!.click();

      expect(router.navigate).toHaveBeenCalledOnceWith(['/boards', 'board-1']);
    });

    it('offers Kanban boards and keeps a linked list view available to unlink', () => {
      availableBoards.set([
        board,
        {
          ...board,
          id: 'list-1',
          title: 'Linked list',
          cols: 1,
          linkedProjectIds: ['project-123'],
        },
        { ...board, id: 'list-2', title: 'Unlinked list', cols: 1 },
      ]);
      fixture.detectChanges();

      expect(component.boardOptions().map((item) => item.id)).toEqual([
        'board-1',
        'list-1',
      ]);
      expect(component.linkedBoards().map((item) => item.id)).toEqual(['list-1']);
    });

    it('lets the project menu link a board', () => {
      availableBoards.set([board]);
      openMenu();
      const linkBoardButton = menuButtonByIcon('link');
      expect(linkBoardButton).not.toBeNull();

      linkBoardButton!.click();
      fixture.detectChanges();
      const boardOption = Array.from(
        document.querySelectorAll<HTMLButtonElement>('[role="menuitemcheckbox"]'),
      ).find((button) => button.textContent?.includes(board.title));
      expect(boardOption).toBeTruthy();
      boardOption!.click();

      expect(toggleProjectLink).toHaveBeenCalledOnceWith(board.id, 'project-123');
    });

    it('hides the link action when Views are disabled', () => {
      availableBoards.set([board]);
      appFeatures.set({ isBoardsEnabled: false });
      openMenu();

      expect(menuButtonByIcon('link')).toBeNull();
      component.toggleBoardLink(board.id);
      expect(toggleProjectLink).not.toHaveBeenCalled();
    });
  });

  describe('completeProject()', () => {
    const undoneInfo = {
      topLevelTasks: [{ id: 't1', isDone: false } as any],
      allTasks: [{ id: 't1', isDone: false } as any],
      unfinishedTasks: [{ id: 't1', isDone: false } as any],
      topLevelTasksWithUnfinishedWork: [{ id: 't1', isDone: false } as any],
    };

    it('completes the project and navigates away when it is active', async () => {
      mockWorkContextService.activeWorkContextId = 'project-123';
      await component.completeProject();
      expect(mockProjectService.complete).toHaveBeenCalledWith(
        'project-123',
        logicalDoneOn,
      );
      expect(router.navigateByUrl).toHaveBeenCalledWith('/');
    });

    it('does not navigate when completing a non-active project', async () => {
      mockWorkContextService.activeWorkContextId = 'other-project';
      await component.completeProject();
      expect(mockProjectService.complete).toHaveBeenCalled();
      expect(router.navigateByUrl).not.toHaveBeenCalled();
    });

    it('moves unfinished tasks to the Inbox when chosen, then completes', async () => {
      mockProjectService.getCompletionInfo.and.returnValue(Promise.resolve(undoneInfo));
      resolveResult$ = of('inbox');
      await component.completeProject();
      expect(mockProjectService.moveTasksToInbox).toHaveBeenCalledWith(
        undoneInfo.topLevelTasksWithUnfinishedWork,
      );
      expect(mockProjectService.complete).toHaveBeenCalled();
      // Resolution must run BEFORE the flag flip, else the project is archived
      // while its unfinished tasks are still attached.
      expect(mockProjectService.moveTasksToInbox).toHaveBeenCalledBefore(
        mockProjectService.complete,
      );
    });

    it('resolves using the initially captured info, not a re-fetch', async () => {
      const refreshedInfo = {
        topLevelTasks: [{ id: 't2', isDone: false } as any],
        allTasks: [{ id: 't2', isDone: false } as any],
        unfinishedTasks: [{ id: 't2', isDone: false } as any],
        topLevelTasksWithUnfinishedWork: [{ id: 't2', isDone: false } as any],
      };
      // First call gates the resolve prompt; the second (post-resolution) only
      // feeds the celebration stats — it must NOT change which tasks get resolved.
      mockProjectService.getCompletionInfo.and.returnValues(
        Promise.resolve(undoneInfo),
        Promise.resolve(refreshedInfo),
      );
      resolveResult$ = of('inbox');

      await component.completeProject();

      expect(mockProjectService.moveTasksToInbox).toHaveBeenCalledWith(
        undoneInfo.topLevelTasksWithUnfinishedWork,
      );
    });

    it('recomputes completion info after resolving so stats reflect the final list', async () => {
      mockProjectService.getCompletionInfo.and.returnValue(Promise.resolve(undoneInfo));
      resolveResult$ = of('markDone');

      await component.completeProject();

      // Once to gate the prompt, once after resolution for the stats.
      expect(mockProjectService.getCompletionInfo).toHaveBeenCalledTimes(2);
    });

    it('fetches completion info only once when there is no unfinished work', async () => {
      await component.completeProject();
      expect(mockProjectService.getCompletionInfo).toHaveBeenCalledTimes(1);
    });

    it('shows an error and aborts when completion info cannot be loaded', async () => {
      spyOn(console, 'error');
      const snackSpy = spyOn(TestBed.inject(SnackService), 'open');
      mockProjectService.getCompletionInfo.and.returnValue(
        Promise.reject(new Error('archive load failed')),
      );

      await component.completeProject();

      expect(mockProjectService.complete).not.toHaveBeenCalled();
      expect(snackSpy).toHaveBeenCalled();
    });

    it('marks all unfinished tasks done when chosen, then completes', async () => {
      mockProjectService.getCompletionInfo.and.returnValue(Promise.resolve(undoneInfo));
      resolveResult$ = of('markDone');
      await component.completeProject();
      expect(mockProjectService.markTasksDone).toHaveBeenCalledWith(
        undoneInfo.unfinishedTasks,
      );
      expect(mockProjectService.complete).toHaveBeenCalled();
      // Resolution must run BEFORE the flag flip.
      expect(mockProjectService.markTasksDone).toHaveBeenCalledBefore(
        mockProjectService.complete,
      );
    });

    it('does not move unfinished tasks when Inbox is chosen but confirmation is cancelled', async () => {
      mockProjectService.getCompletionInfo.and.returnValue(Promise.resolve(undoneInfo));
      resolveResult$ = of('inbox');
      confirmResult$ = of(false);

      await component.completeProject();

      expect(mockProjectService.complete).not.toHaveBeenCalled();
      expect(
        mockMatDialog.open.calls
          .allArgs()
          .some((args) => args[0] === DialogProjectCompleteComponent),
      ).toBe(false);
    });

    it('does not mark unfinished tasks done when chosen but confirmation is cancelled', async () => {
      mockProjectService.getCompletionInfo.and.returnValue(Promise.resolve(undoneInfo));
      resolveResult$ = of('markDone');
      confirmResult$ = of(false);

      await component.completeProject();

      expect(mockProjectService.complete).not.toHaveBeenCalled();
      expect(
        mockMatDialog.open.calls
          .allArgs()
          .some((args) => args[0] === DialogProjectCompleteComponent),
      ).toBe(false);
    });

    it('aborts without completing when the unfinished-task prompt is cancelled', async () => {
      mockProjectService.getCompletionInfo.and.returnValue(Promise.resolve(undoneInfo));
      resolveResult$ = of(undefined);
      await component.completeProject();
      expect(mockProjectService.complete).not.toHaveBeenCalled();
    });

    it('asks for confirmation before completing', async () => {
      await component.completeProject();
      expect(mockMatDialog.open).toHaveBeenCalledWith(
        DialogConfirmComponent,
        jasmine.objectContaining({
          data: jasmine.objectContaining({
            message: jasmine.any(String),
          }),
        }),
      );
      expect(mockProjectService.complete).toHaveBeenCalled();
      const confirmCall = mockMatDialog.open.calls
        .all()
        .find((call) => call.args[0] === DialogConfirmComponent);
      expect((confirmCall as any)?.invocationOrder).toBeLessThan(
        (mockProjectService.complete.calls.first() as any).invocationOrder,
      );
    });

    it('opens the celebration as a fullscreen overlay', async () => {
      await component.completeProject();
      expect(mockMatDialog.open).toHaveBeenCalledWith(
        DialogProjectCompleteComponent,
        jasmine.objectContaining({
          panelClass: 'project-complete-fullscreen-dialog',
          ariaLabelledBy: 'project-complete-title',
        }),
      );
    });

    it('aborts without completing when confirmation is cancelled', async () => {
      confirmResult$ = of(false);
      await component.completeProject();
      expect(mockProjectService.complete).not.toHaveBeenCalled();
    });
  });

  describe('unplanAllTodayTasks()', () => {
    it('marks the cleared dates as not cleared one by one by the user', async () => {
      component.contextId = TODAY_TAG.id;
      mockWorkContextService.mainListTasks$ = of([
        { id: 'a', isDone: false, dueDay: '2026-06-05' },
      ]);

      await component.unplanAllTodayTasks();

      expect(mockStore.dispatch).toHaveBeenCalledOnceWith(
        TaskSharedActions.unscheduleTask({
          id: 'a',
          isSkipToast: true,
          isIndirectDateChange: true,
        }),
      );
    });
  });

  describe('openAppearance()', () => {
    it('opens the picker for this project', async () => {
      await component.openAppearance();

      expect(mockAppearanceService.open).toHaveBeenCalledOnceWith({
        contextId: 'project-123',
        isProject: true,
      });
    });
  });

  describe('rename()', () => {
    it('updates the project title once when a different title is entered', async () => {
      promptResult$ = of('  New project  ');
      await component.rename();
      expect(mockProjectService.update).toHaveBeenCalledOnceWith('project-123', {
        title: 'New project',
      });
    });

    it('does not update the project when the title is unchanged', async () => {
      promptResult$ = of('Demo project');
      await component.rename();
      expect(mockProjectService.update).not.toHaveBeenCalled();
    });

    it('does not update the project when the prompt is empty or cancelled', async () => {
      promptResult$ = of('   ');
      await component.rename();
      promptResult$ = of(undefined);
      await component.rename();
      expect(mockProjectService.update).not.toHaveBeenCalled();
    });

    it('does nothing when the project cannot be found', async () => {
      mockProjectService.getByIdOnce$.and.returnValue(of(undefined as any));
      promptResult$ = of('New project');
      await component.rename();
      expect(mockMatDialog.open).not.toHaveBeenCalled();
      expect(mockProjectService.update).not.toHaveBeenCalled();
    });

    it('updates the tag title once when a different title is entered', async () => {
      component.contextId = 'tag-1';
      component.contextTypeSet = WorkContextType.TAG;
      promptResult$ = of('New tag');
      await component.rename();
      expect(mockTagService.updateTag).toHaveBeenCalledOnceWith('tag-1', {
        title: 'New tag',
      });
      expect(mockProjectService.update).not.toHaveBeenCalled();
    });

    it('does not update the tag when the title is unchanged or the prompt is cancelled', async () => {
      component.contextId = 'tag-1';
      component.contextTypeSet = WorkContextType.TAG;
      promptResult$ = of('Demo tag');
      await component.rename();
      promptResult$ = of(undefined);
      await component.rename();
      expect(mockTagService.updateTag).not.toHaveBeenCalled();
    });

    it('does nothing and does not throw when the tag cannot be found', async () => {
      component.contextId = 'missing-tag';
      component.contextTypeSet = WorkContextType.TAG;
      mockTagService.getTagById$.and.returnValue(of(undefined as any));
      promptResult$ = of('New tag');
      await expectAsync(component.rename()).toBeResolved();
      expect(mockMatDialog.open).not.toHaveBeenCalled();
      expect(mockTagService.updateTag).not.toHaveBeenCalled();
    });
  });

  describe('archived state', () => {
    it('detects an archived project on init', async () => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', title: 'Demo project', isArchived: true } as any),
      );
      fixture.detectChanges();
      expect(await firstValueFrom(component.isArchived$)).toBe(true);
    });

    it('stays false for a non-archived project', async () => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', title: 'Demo project', isArchived: false } as any),
      );
      fixture.detectChanges();
      expect(await firstValueFrom(component.isArchived$)).toBe(false);
    });

    // The title bar keeps one instance across context switches.
    it('follows a switch to another context', async () => {
      fixture.detectChanges();
      mockProjectService.getByIdLive$.and.callFake((id: string) =>
        of({ id, isArchived: id === 'project-456' } as any),
      );
      host.contextId.set('project-456');
      fixture.detectChanges();
      expect(await firstValueFrom(component.isArchived$)).toBe(true);

      host.contextId.set('tag-1');
      host.contextType.set(WorkContextType.TAG);
      fixture.detectChanges();
      expect(component.isForProject).toBe(false);
      expect(await firstValueFrom(component.isArchived$)).toBe(false);
    });

    it('does not look up a project when the context is a tag', async () => {
      host.contextType.set(WorkContextType.TAG);
      mockProjectService.getByIdLive$.calls.reset();
      fixture.detectChanges();
      expect(mockProjectService.getByIdLive$).not.toHaveBeenCalled();
      expect(await firstValueFrom(component.isArchived$)).toBe(false);
    });
  });

  describe('restoreProject()', () => {
    it('unarchives the project', async () => {
      mockProjectService.unarchive.and.returnValue(Promise.resolve());
      await component.restoreProject();
      expect(mockProjectService.unarchive).toHaveBeenCalledWith('project-123');
    });
  });

  describe('filter item', () => {
    it('is left out by default', () => {
      openMenu();
      expect(menuButtonByIcon('filter_list')).toBeNull();
    });

    it('comes first and tells the title bar about a click', () => {
      host.hasFilterItem.set(true);
      openMenu();

      const item = menuButtonByIcon('filter_list')!;
      expect(item.previousElementSibling).toBeNull();
      item.click();
      expect(host.filterItemClicks).toBe(1);
    });
  });

  describe('rendered archive/restore action', () => {
    it('renders Restore (and wires it up) for an archived project', async () => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', isArchived: true } as any),
      );
      mockProjectService.getByIdOnce$.and.returnValue(
        of({ id: 'project-123', isArchived: true, isDone: false } as any),
      );
      mockProjectService.unarchive.and.returnValue(Promise.resolve());
      openMenu();

      expect(menuButtonByIcon('archive')).toBeNull();
      const restoreBtn = menuButtonByIcon('unarchive');
      expect(restoreBtn).toBeTruthy();

      restoreBtn!.click();
      await fixture.whenStable();
      expect(mockProjectService.unarchive).toHaveBeenCalledWith('project-123');
    });

    it('renders Reopen for a completed project', async () => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', isArchived: true, isDone: true } as any),
      );
      mockProjectService.getByIdOnce$.and.returnValue(
        of({ id: 'project-123', isArchived: true, isDone: true } as any),
      );
      openMenu();

      const reopenBtn = menuButtonByIcon('replay');
      expect(reopenBtn).toBeTruthy();

      reopenBtn!.click();
      await fixture.whenStable();
      expect(mockProjectService.reopen).toHaveBeenCalledWith('project-123', {
        id: 'project-123',
        isArchived: true,
        isDone: true,
      } as any);
    });

    it('renders Complete but not Archive for a non-archived project', async () => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', isArchived: false } as any),
      );
      openMenu();

      // Archive was collapsed into Complete — it's the single retire path.
      expect(menuButtonByIcon('unarchive')).toBeNull();
      expect(menuButtonByIcon('archive')).toBeNull();
      expect(menuButtonByIcon('check_circle')).toBeTruthy();
    });
  });

  describe('shareProjectOnPlainspace()', () => {
    it('provisions sharing for the project via the share service', async () => {
      mockProjectService.getByIdOnce$.and.returnValue(
        of({ id: 'project-123', title: 'Demo project' } as any),
      );
      await component.shareProjectOnPlainspace();
      expect(mockPlainspaceShareService.shareProjectOnPlainspace).toHaveBeenCalledWith(
        'project-123',
        'Demo project',
      );
    });

    it('does nothing when the project cannot be found', async () => {
      mockProjectService.getByIdOnce$.and.returnValue(of(undefined as any));
      await component.shareProjectOnPlainspace();
      expect(mockPlainspaceShareService.shareProjectOnPlainspace).not.toHaveBeenCalled();
    });
  });

  describe('rendered Collaborate-on-Plainspace action', () => {
    it('renders the action for an active, not-yet-shared project and wires it up', async () => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', isArchived: false } as any),
      );
      mockProjectService.getByIdOnce$.and.returnValue(
        of({ id: 'project-123', title: 'Demo project' } as any),
      );
      isSharedOnPlainspace$ = of(false);
      openMenu();

      const shareBtn = menuButtonByIcon('group_add');
      expect(shareBtn).toBeTruthy();

      shareBtn!.click();
      await fixture.whenStable();
      expect(mockPlainspaceShareService.shareProjectOnPlainspace).toHaveBeenCalledWith(
        'project-123',
        'Demo project',
      );
    });

    it('hides the action once the project is already shared', async () => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', isArchived: false } as any),
      );
      isSharedOnPlainspace$ = of(true);
      openMenu();

      expect(menuButtonByIcon('group_add')).toBeNull();
    });

    it('does not render the action for a tag context', async () => {
      host.contextType.set(WorkContextType.TAG);
      openMenu();

      expect(menuButtonByIcon('group_add')).toBeNull();
    });
  });

  describe('rendered Copy-invite-link action', () => {
    beforeEach(() => {
      mockProjectService.getByIdLive$.and.returnValue(
        of({ id: 'project-123', isArchived: false } as any),
      );
    });

    // The URL is resolved when the menu opens, so the click copies straight
    // away, inside its user activation (WebKit refuses a later write).
    it('copies the URL resolved when the menu opened', () => {
      mockPlainspaceShareService.inviteUrl$.and.returnValue(
        of('https://plainspace.org/demo'),
      );
      openMenu();

      const copyBtn = menuButtonByIcon('link');
      expect(copyBtn).toBeTruthy();
      copyBtn!.click();
      expect(mockPlainspaceShareService.copyInviteUrl).toHaveBeenCalledWith(
        'https://plainspace.org/demo',
      );
    });

    it('hides the action while no invite URL resolves (not shared, offline)', () => {
      openMenu();
      expect(menuButtonByIcon('link')).toBeNull();
    });
  });
});
