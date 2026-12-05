import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { signal } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';
import { MatDialog } from '@angular/material/dialog';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { TranslateModule } from '@ngx-translate/core';
import { of, Subject } from 'rxjs';
import { TaskMultiSelectBarComponent } from './task-multi-select-bar.component';
import { TaskMultiSelectService } from '../task-multi-select.service';
import { TaskBulkActionService } from '../task-bulk-action.service';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { TaskFocusService } from '../task-focus.service';
import { WorkContextType } from '../../work-context/work-context.model';
import { DEFAULT_TASK, Task } from '../task.model';
import { DEFAULT_PROJECT } from '../../project/project.const';
import { T } from '../../../t.const';

describe('TaskMultiSelectBarComponent', () => {
  let fixture: ComponentFixture<TaskMultiSelectBarComponent>;
  let multiSelect: TaskMultiSelectService;
  let taskFocusService: TaskFocusService;
  let routerEvents$: Subject<unknown>;
  let workContext$: Subject<{ activeId: string; activeType: WorkContextType }>;
  let selectedTasks: ReturnType<typeof signal<Task[]>>;

  beforeEach(async () => {
    routerEvents$ = new Subject();
    workContext$ = new Subject();
    selectedTasks = signal<Task[]>([]);
    await TestBed.configureTestingModule({
      imports: [
        TaskMultiSelectBarComponent,
        NoopAnimationsModule,
        TranslateModule.forRoot(),
      ],
      providers: [
        TaskMultiSelectService,
        { provide: Router, useValue: { events: routerEvents$.asObservable() } },
        {
          provide: WorkContextService,
          useValue: {
            activeWorkContextTypeAndId$: workContext$.asObservable(),
            activeWorkContext$: of(undefined),
            isTodayListSignal: signal(false),
          },
        },
        {
          provide: TaskBulkActionService,
          useValue: {
            selectedTasks,
            hasUndone: signal(false),
            hasParentTasks: signal(false),
            hasScheduled: signal(false),
            hasDeadline: signal(false),
            hasEstimatable: signal(false),
            onBulkMenuClosed: jasmine.createSpy('onBulkMenuClosed'),
            onSelectionEnded: jasmine.createSpy('onSelectionEnded'),
          },
        },
        {
          provide: ProjectService,
          useValue: {
            getProjectsWithoutIdInTreeOrder$: (id: string | null) =>
              of(
                ['p1', 'p2']
                  .filter((projectId) => projectId !== id)
                  .map((projectId) => ({ ...DEFAULT_PROJECT, id: projectId })),
              ),
          },
        },
        {
          provide: TagService,
          useValue: { tagsNoMyDayAndNoListInTreeOrder: signal([]) },
        },
        {
          provide: MenuTreeService,
          useValue: {
            projectFolderMap: signal(new Map()),
            tagFolderMap: signal(new Map()),
          },
        },
        { provide: GlobalConfigService, useValue: { cfg: signal(undefined) } },
        { provide: MatDialog, useValue: { openDialogs: [] } },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(TaskMultiSelectBarComponent);
    multiSelect = TestBed.inject(TaskMultiSelectService);
    taskFocusService = TestBed.inject(TaskFocusService);
    fixture.detectChanges();
  });

  it('shows the bar only while something is selected or touch mode is on', () => {
    expect(fixture.nativeElement.querySelector('.bar')).toBeNull();
    multiSelect.toggle('a');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bar')).not.toBeNull();
    multiSelect.toggle('a');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bar')).toBeNull();
    multiSelect.enterTouchSelectionMode('b');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.bar')).not.toBeNull();
  });

  it('clears the selection on navigation', () => {
    multiSelect.toggle('a');
    routerEvents$.next(new NavigationEnd(1, '/x', '/x'));
    expect(multiSelect.count()).toBe(0);
  });

  it('offers both projects when selecting a mixed-project list from empty', async () => {
    expect(multiSelect.count()).toBe(0);
    selectedTasks.set([
      { ...DEFAULT_TASK, id: 'a', title: 'A', projectId: 'p1' },
      { ...DEFAULT_TASK, id: 'b', title: 'B', projectId: 'p2' },
    ]);
    multiSelect.toggle('a');
    multiSelect.toggle('b');
    fixture.detectChanges();
    await fixture.whenStable();

    expect(fixture.componentInstance.moveToProjectList().map((p) => p.id)).toEqual([
      'p1',
      'p2',
    ]);
  });

  it('clears the selection on work-context change', () => {
    multiSelect.toggle('a');
    workContext$.next({ activeId: 'p2', activeType: WorkContextType.PROJECT });
    expect(multiSelect.count()).toBe(0);
  });

  it('the ✕ button clears', () => {
    multiSelect.toggle('a');
    fixture.detectChanges();
    (
      fixture.nativeElement.querySelector(
        '.bar button[mat-icon-button]',
      ) as HTMLButtonElement
    ).click();
    expect(multiSelect.count()).toBe(0);
  });

  it('registers the open bulk menu as the active closable menu and clears it on close', () => {
    fixture.componentInstance.onMenuOpened();
    expect(taskFocusService.isTaskContextMenuOpen()).toBeTrue();
    expect(taskFocusService.closeActiveTaskContextMenu()).not.toBeNull();
    fixture.componentInstance.onMenuClosed();
    expect(taskFocusService.isTaskContextMenuOpen()).toBeFalse();
    expect(taskFocusService.closeActiveTaskContextMenu()).toBeNull();
  });

  it('lists None, a divider, then Low, Medium, High in the priority menu', fakeAsync(() => {
    multiSelect.toggle('a');
    fixture.detectChanges();
    const moreBtn = Array.from(
      fixture.nativeElement.querySelectorAll('.bar button') as NodeListOf<HTMLElement>,
    ).find((b) => b.textContent?.includes('more_horiz'));
    moreBtn!.click();
    fixture.detectChanges();
    tick();
    const priorityTrigger = Array.from(
      document.querySelectorAll<HTMLElement>('.cdk-overlay-container [mat-menu-item]'),
    ).find((el) => el.textContent?.trim().endsWith(T.F.TASK.CMP.PRIORITY));
    priorityTrigger!.click();
    fixture.detectChanges();
    tick();

    const panels = document.querySelectorAll(
      '.cdk-overlay-container .mat-mdc-menu-panel',
    );
    const entries = Array.from(
      panels[panels.length - 1].querySelectorAll<HTMLElement>(
        '[mat-menu-item], mat-divider',
      ),
    ).map((el) =>
      el.tagName === 'MAT-DIVIDER'
        ? '---'
        : (el.textContent ?? '').replace('remove', '').trim(),
    );

    expect(entries).toEqual([
      T.F.TASK.CMP.PRIORITY_NONE,
      '---',
      T.F.TASK.CMP.PRIORITY_LOW,
      T.F.TASK.CMP.PRIORITY_MEDIUM,
      T.F.TASK.CMP.PRIORITY_HIGH,
    ]);
    fixture.componentInstance.onMenuClosed();
    multiSelect.toggle('a');
    fixture.detectChanges();
    tick(500);
  }));

  it('closes the open tag submenu with the bulk menu and tells the bulk service (#11943)', fakeAsync(() => {
    const panels = (): number =>
      document.querySelectorAll('.cdk-overlay-container .mat-mdc-menu-panel').length;
    multiSelect.enterTouchSelectionMode('a');
    fixture.detectChanges();
    const moreBtn = Array.from(
      fixture.nativeElement.querySelectorAll('.bar button') as NodeListOf<HTMLElement>,
    ).find((b) => b.textContent?.includes('more_horiz'));
    moreBtn!.click();
    fixture.detectChanges();
    tick();
    fixture.componentInstance.onMenuOpened();
    const tagTrigger = Array.from(
      document.querySelectorAll<HTMLElement>('.cdk-overlay-container [mat-menu-item]'),
    ).find((el) => el.textContent?.includes(T.F.TASK.CMP.TOGGLE_TAGS));
    tagTrigger!.click();
    fixture.detectChanges();
    tick();
    expect(panels()).toBe(2);

    // A tag toggle keeps the touch selection, so the bar and its trigger stay
    // and the bulk menu closes as a whole (Android back, backdrop tap).
    taskFocusService.closeActiveTaskContextMenu()!();
    fixture.detectChanges();
    tick(500);

    expect(panels()).toBe(0);
    expect(TestBed.inject(TaskBulkActionService).onBulkMenuClosed).toHaveBeenCalled();
    multiSelect.clear();
    fixture.detectChanges();
    tick(500);
  }));

  it('closes the tag submenu when the selection ends with the menus open (#11943)', fakeAsync(() => {
    const panels = (): number =>
      document.querySelectorAll('.cdk-overlay-container .mat-mdc-menu-panel').length;
    const bulk = TestBed.inject(TaskBulkActionService);
    multiSelect.enterTouchSelectionMode('a');
    fixture.detectChanges();
    const moreBtn = Array.from(
      fixture.nativeElement.querySelectorAll('.bar button') as NodeListOf<HTMLElement>,
    ).find((b) => b.textContent?.includes('more_horiz'));
    moreBtn!.click();
    fixture.detectChanges();
    tick();
    fixture.componentInstance.onMenuOpened();
    Array.from(
      document.querySelectorAll<HTMLElement>('.cdk-overlay-container [mat-menu-item]'),
    )
      .find((el) => el.textContent?.includes(T.F.TASK.CMP.TOGGLE_TAGS))!
      .click();
    fixture.detectChanges();
    tick();
    expect(panels()).toBe(2);
    (bulk.onSelectionEnded as jasmine.Spy).calls.reset();

    // The tagged rows left the view: the bar and its trigger go away, and
    // Material disposes the bulk menu without emitting `closed`.
    multiSelect.clear();
    fixture.detectChanges();
    tick(500);

    expect(panels()).toBe(0);
    expect(bulk.onSelectionEnded).toHaveBeenCalled();
    expect(bulk.onBulkMenuClosed).not.toHaveBeenCalled();
    expect(taskFocusService.isTaskContextMenuOpen()).toBeFalse();
    expect(taskFocusService.closeActiveTaskContextMenu()).toBeNull();
  }));

  it('keeps a menu opened at a row open when the selection ends', fakeAsync(() => {
    const panels = (): number =>
      document.querySelectorAll('.cdk-overlay-container .mat-mdc-menu-panel').length;
    multiSelect.toggle('a');
    fixture.detectChanges();
    fixture.componentInstance.positionedTrigger()!.openMenu();
    fixture.componentInstance.onMenuOpened();
    fixture.detectChanges();
    tick();

    multiSelect.clear();
    fixture.detectChanges();
    tick(500);

    expect(panels()).toBe(1);
    expect(taskFocusService.isTaskContextMenuOpen()).toBeTrue();
    taskFocusService.closeActiveTaskContextMenu()!();
    fixture.detectChanges();
    tick(500);
    expect(panels()).toBe(0);
  }));

  it('clears the selection when the bar is destroyed', () => {
    multiSelect.toggle('a');
    fixture.destroy();
    expect(multiSelect.count()).toBe(0);
  });

  for (const tag of ['task', 'planner-task']) {
    it(`restores menu focus to the live ${tag} when its old host is still rendered`, fakeAsync(() => {
      const container = document.createElement('div');
      const oldRow = document.createElement(tag);
      const liveRow = document.createElement(tag);
      for (const row of [oldRow, liveRow]) {
        row.setAttribute('data-task-id', 'a');
        row.setAttribute('data-task-selectable', 'true');
        row.tabIndex = 0;
        container.appendChild(row);
      }
      document.body.appendChild(container);
      try {
        multiSelect.toggle('a');
        multiSelect.removeWhenUnrendered('a', oldRow);

        fixture.componentInstance.onMenuClosed();

        expect(document.activeElement).toBe(liveRow);
        tick();
      } finally {
        container.remove();
      }
    }));
  }
});
