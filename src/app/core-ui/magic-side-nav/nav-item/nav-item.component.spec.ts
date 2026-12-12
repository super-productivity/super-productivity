import { CUSTOM_ELEMENTS_SCHEMA, Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CdkDragPlaceholder } from '@angular/cdk/drag-drop';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatMenu, MatMenuItem, MatMenuModule } from '@angular/material/menu';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { By } from '@angular/platform-browser';
import { provideRouter, RouterLink, RouterModule } from '@angular/router';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { TranslatePipe, provideTranslateService } from '@ngx-translate/core';

import { NavItemComponent } from './nav-item.component';
import { GlobalThemeService } from '../../../core/theme/global-theme.service';
import { MagicNavConfigService } from '../magic-nav-config.service';
import {
  selectAllTasks,
  selectOpenTaskIds,
} from '../../../features/tasks/store/task.selectors';
import { selectArchivedProjectIds } from '../../../features/project/store/project.selectors';
import { DEFAULT_TASK, Task } from '../../../features/tasks/task.model';
import {
  WorkContextCommon,
  WorkContextType,
} from '../../../features/work-context/work-context.model';
import { ContextMenuComponent } from '../../../ui/context-menu/context-menu.component';
import {
  MenuTreeKind,
  MenuTreeViewNode,
} from '../../../features/menu-tree/store/menu-tree.model';
import { PluginIconComponent } from '../../../plugins/ui/plugin-icon/plugin-icon.component';

@Component({
  selector: 'work-context-menu',
  template: '',
  standalone: true,
})
class WorkContextMenuStubComponent {
  menu = (): MatMenu => ({}) as MatMenu;
}

@Component({
  template: `
    <nav-item
      [container]="'group'"
      [label]="'Projects'"
      [expanded]="expanded()"
      [ariaControls]="'projects-children'"
      [menuTriggerFor]="withMenu() ? menu : null"
    ></nav-item>
    <mat-menu #menu="matMenu">
      <button mat-menu-item>Item</button>
    </mat-menu>
  `,
  imports: [NavItemComponent, MatMenu, MatMenuItem],
})
class HostComponent {
  readonly expanded = signal(false);
  readonly withMenu = signal(false);
}

describe('NavItemComponent group header', () => {
  let fixture: ComponentFixture<HostComponent>;

  const headerBtn = (): HTMLButtonElement =>
    fixture.nativeElement.querySelector('nav-item button.nav-link');

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [{ selector: selectOpenTaskIds, value: new Set<string>() }],
        }),
        { provide: GlobalThemeService, useValue: { registerSvgIcon: () => undefined } },
        { provide: MagicNavConfigService, useValue: {} },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HostComponent);
  });

  it('exposes its expanded state when it has no menu', () => {
    fixture.detectChanges();
    expect(headerBtn().getAttribute('aria-expanded')).toBe('false');
    expect(headerBtn().getAttribute('aria-controls')).toBe('projects-children');
    expect(headerBtn().hasAttribute('aria-haspopup')).toBeFalse();

    fixture.componentInstance.expanded.set(true);
    fixture.detectChanges();
    expect(headerBtn().getAttribute('aria-expanded')).toBe('true');
  });

  it('reports a section that starts expanded as expanded', () => {
    fixture.componentInstance.expanded.set(true);
    fixture.detectChanges();

    expect(headerBtn().getAttribute('aria-expanded')).toBe('true');
  });

  it('leaves aria-expanded to the menu trigger when it has a menu', () => {
    fixture.componentInstance.withMenu.set(true);
    fixture.detectChanges();

    expect(headerBtn().getAttribute('aria-haspopup')).toBe('menu');
    expect(headerBtn().getAttribute('aria-expanded')).toBe('false');

    headerBtn().click();
    fixture.detectChanges();

    expect(headerBtn().getAttribute('aria-expanded')).toBe('true');
  });
});

@Component({
  template: `
    <nav-item
      [container]="'route'"
      [navRoute]="'/planner'"
      [label]="'Planner'"
      [icon]="'edit_calendar'"
      [featureConfigKey]="'isPlannerEnabled'"
    ></nav-item>
  `,
  imports: [NavItemComponent],
})
class FeatureRowHostComponent {}

describe('NavItemComponent row menu', () => {
  let fixture: ComponentFixture<FeatureRowHostComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [FeatureRowHostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideRouter([]),
        provideMockStore({
          selectors: [{ selector: selectOpenTaskIds, value: new Set<string>() }],
        }),
        { provide: GlobalThemeService, useValue: { registerSvgIcon: () => undefined } },
        { provide: MagicNavConfigService, useValue: {} },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FeatureRowHostComponent);
    fixture.detectChanges();
  });

  // On touch the "more" button is hidden, so the row itself must open the menu.
  it('opts its row menu into touch long-press', () => {
    const contextMenu = fixture.debugElement
      .query(By.directive(ContextMenuComponent))
      .injector.get(ContextMenuComponent);

    expect(contextMenu.isTouchLongPress()).toBeTrue();
  });

  // The button stays in the DOM (and the tab order) for keyboard and
  // screen-reader users; only touch styling takes it out of sight.
  it('keeps the more-actions button in the DOM', () => {
    const btn: HTMLButtonElement = fixture.nativeElement.querySelector('.additional-btn');
    expect(btn).not.toBeNull();
    expect(btn.getAttribute('aria-label')).toBeTruthy();
  });
});

@Component({
  template: `
    <nav-item
      [workContext]="project"
      [type]="WorkContextType.PROJECT"
    ></nav-item>
    <nav-item
      [workContext]="tag"
      [type]="WorkContextType.TAG"
    ></nav-item>
  `,
  imports: [NavItemComponent],
})
class WorkContextRowsHostComponent {
  readonly WorkContextType = WorkContextType;
  readonly project = {
    id: 'project',
    title: 'Project',
    taskIds: ['open-task', 'another-open-task', 'done-task', 'missing-task'],
    advancedCfg: {},
    theme: {},
  } as unknown as WorkContextCommon;
  readonly tag = {
    id: 'tag',
    title: 'Tag',
    taskIds: ['open-task'],
    advancedCfg: {},
    theme: {},
  } as unknown as WorkContextCommon;
}

describe('NavItemComponent task count badges', () => {
  let fixture: ComponentFixture<WorkContextRowsHostComponent>;
  let store: MockStore;
  const hideNavTaskCount = signal<boolean | undefined>(false);

  beforeEach(async () => {
    hideNavTaskCount.set(false);
    await TestBed.configureTestingModule({
      imports: [WorkContextRowsHostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [{ selector: selectOpenTaskIds, value: new Set(['open-task']) }],
        }),
        { provide: GlobalThemeService, useValue: {} },
        {
          provide: MagicNavConfigService,
          useValue: { isHideNavTaskCount: hideNavTaskCount },
        },
        provideRouter([]),
      ],
    })
      .overrideComponent(NavItemComponent, {
        set: {
          imports: [
            RouterLink,
            RouterModule,
            CdkDragPlaceholder,
            MatIconButton,
            MatIcon,
            MatMenuItem,
            MatMenuModule,
            TranslatePipe,
            PluginIconComponent,
            WorkContextMenuStubComponent,
          ],
          schemas: [CUSTOM_ELEMENTS_SCHEMA],
        },
      })
      .compileComponents();
    fixture = TestBed.createComponent(WorkContextRowsHostComponent);
    store = TestBed.inject(MockStore);
    fixture.detectChanges();
  });

  const badges = (): HTMLElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll('.task-count'));
  const rows = (): HTMLElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll('button.nav-link'));
  const rowTaskClasses = (): boolean[] =>
    rows().map((row) => row.classList.contains('has-tasks'));

  it('shows the correct open-task count for projects and tags when false', () => {
    expect(badges().map((badge) => badge.textContent?.trim())).toEqual(['1', '1']);
    expect(rowTaskClasses()).toEqual([true, true]);
  });

  it('shows badges for projects and tags when the setting is undefined', () => {
    hideNavTaskCount.set(undefined);
    fixture.detectChanges();
    expect(badges().length).toBe(2);
    expect(rowTaskClasses()).toEqual([true, true]);
  });

  it('hides badges for projects and tags when the setting is true', () => {
    hideNavTaskCount.set(true);
    fixture.detectChanges();
    expect(badges().length).toBe(0);
    expect(rowTaskClasses()).toEqual([false, false]);
  });

  it('reacts to setting and task count changes', () => {
    hideNavTaskCount.set(true);
    fixture.detectChanges();
    expect(badges().length).toBe(0);
    expect(rowTaskClasses()).toEqual([false, false]);

    hideNavTaskCount.set(false);
    fixture.detectChanges();
    expect(badges().map((badge) => badge.textContent?.trim())).toEqual(['1', '1']);
    expect(rowTaskClasses()).toEqual([true, true]);

    store.overrideSelector(
      selectOpenTaskIds,
      new Set(['open-task', 'another-open-task']),
    );
    store.refreshState();
    fixture.detectChanges();
    expect(badges().map((badge) => badge.textContent?.trim())).toEqual(['2', '1']);
    expect(rowTaskClasses()).toEqual([true, true]);

    hideNavTaskCount.set(true);
    fixture.detectChanges();
    expect(badges().length).toBe(0);
    expect(rowTaskClasses()).toEqual([false, false]);

    hideNavTaskCount.set(false);
    fixture.detectChanges();
    expect(badges().map((badge) => badge.textContent?.trim())).toEqual(['2', '1']);
    expect(rowTaskClasses()).toEqual([true, true]);
  });
});

describe('NavItemComponent open-task count', () => {
  let fixture: ComponentFixture<NavItemComponent>;
  let store: MockStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [NavItemComponent],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [
            {
              selector: selectAllTasks,
              value: [
                {
                  ...DEFAULT_TASK,
                  id: 'active-open',
                  projectId: 'active',
                  isDone: false,
                  subTaskIds: [],
                },
                {
                  ...DEFAULT_TASK,
                  id: 'active-done',
                  projectId: 'active',
                  isDone: true,
                  subTaskIds: [],
                },
                {
                  ...DEFAULT_TASK,
                  id: 'archived-open',
                  projectId: 'archived',
                  isDone: false,
                  subTaskIds: [],
                },
                {
                  ...DEFAULT_TASK,
                  id: 'archived-done',
                  projectId: 'archived',
                  isDone: true,
                  subTaskIds: [],
                },
              ] as Task[],
            },
            { selector: selectArchivedProjectIds, value: new Set(['archived']) },
          ],
        }),
        { provide: GlobalThemeService, useValue: {} },
        { provide: MagicNavConfigService, useValue: {} },
      ],
    }).overrideComponent(NavItemComponent, { set: { template: '', imports: [] } });
    fixture = TestBed.createComponent(NavItemComponent);
    store = TestBed.inject(MockStore);
    fixture.componentRef.setInput('workContext', {
      id: 'tag',
      title: 'Tag',
      advancedCfg: {},
      theme: {},
      taskIds: [
        'active-open',
        'active-done',
        'archived-open',
        'archived-done',
        'missing',
      ],
    });
    fixture.detectChanges();
  });

  it('counts only existing undone tasks in active projects', () => {
    expect(fixture.componentInstance.nrOfOpenTasks()).toBe(1);
  });

  it('updates after archiving and unarchiving a project', () => {
    const archivedIds = store.overrideSelector(
      selectArchivedProjectIds,
      new Set<string>(),
    );
    store.refreshState();
    fixture.detectChanges();
    expect(fixture.componentInstance.nrOfOpenTasks()).toBe(2);

    archivedIds.setResult(new Set(['active', 'archived']));
    store.refreshState();
    fixture.detectChanges();
    expect(fixture.componentInstance.nrOfOpenTasks()).toBe(0);
  });
});

@Component({
  template: `
    <nav-item
      [mode]="'folder'"
      [folderId]="'folder-f1'"
      [label]="'Folder'"
      [folderChildren]="children()"
      [expanded]="expanded()"
    ></nav-item>
  `,
  imports: [NavItemComponent],
})
class FolderHostComponent {
  readonly children = signal<MenuTreeViewNode[]>([]);
  readonly expanded = signal(false);
}

describe('NavItemComponent folder open-task count (#5931)', () => {
  let fixture: ComponentFixture<FolderHostComponent>;
  const hideNavTaskCount = signal(false);

  const project = (id: string, taskIds: string[]): MenuTreeViewNode =>
    ({ k: MenuTreeKind.PROJECT, project: { id, taskIds } }) as MenuTreeViewNode;
  const tag = (id: string, taskIds: string[]): MenuTreeViewNode =>
    ({ k: MenuTreeKind.TAG, tag: { id, taskIds } }) as MenuTreeViewNode;
  const folder = (id: string, children: MenuTreeViewNode[]): MenuTreeViewNode => ({
    k: MenuTreeKind.FOLDER,
    id,
    name: id,
    isExpanded: true,
    children,
  });
  const countText = (): string | undefined =>
    fixture.nativeElement.querySelector('.task-count')?.textContent?.trim();

  beforeEach(async () => {
    hideNavTaskCount.set(false);
    await TestBed.configureTestingModule({
      imports: [FolderHostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideRouter([]),
        provideMockStore({
          selectors: [
            { selector: selectOpenTaskIds, value: new Set(['t1', 't2', 't4', 't5']) },
          ],
        }),
        { provide: GlobalThemeService, useValue: { registerSvgIcon: () => undefined } },
        {
          provide: MagicNavConfigService,
          useValue: { isHideNavTaskCount: hideNavTaskCount },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FolderHostComponent);
  });

  it('shows no count for an empty folder', () => {
    fixture.detectChanges();
    expect(countText()).toBeUndefined();
  });

  it('sums the open tasks of the projects inside, skipping done ones', () => {
    fixture.componentInstance.children.set([
      project('p1', ['t1', 't2']),
      project('p2', ['t3', 't4']),
    ]);
    fixture.detectChanges();

    expect(countText()).toBe('3');
  });

  it('includes nested folders', () => {
    fixture.componentInstance.children.set([
      project('p1', ['t1']),
      folder('inner', [project('p2', ['t2']), folder('deep', [project('p3', ['t5'])])]),
    ]);
    fixture.detectChanges();

    expect(countText()).toBe('3');
  });

  it('counts a task that is in several tags only once', () => {
    fixture.componentInstance.children.set([tag('a', ['t1', 't2']), tag('b', ['t2'])]);
    fixture.detectChanges();

    expect(countText()).toBe('2');
  });

  it('hides the count while the folder is expanded', () => {
    fixture.componentInstance.children.set([project('p1', ['t1', 't2'])]);
    fixture.componentInstance.expanded.set(true);
    fixture.detectChanges();

    expect(countText()).toBeUndefined();

    fixture.componentInstance.expanded.set(false);
    fixture.detectChanges();

    expect(countText()).toBe('2');
  });

  it('hides the count when nav task counts are turned off', () => {
    fixture.componentInstance.children.set([project('p1', ['t1', 't2'])]);
    hideNavTaskCount.set(true);
    fixture.detectChanges();

    expect(countText()).toBeUndefined();
  });
});
