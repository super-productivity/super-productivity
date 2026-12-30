import { Component, signal, viewChild, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatMenuTrigger } from '@angular/material/menu';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { OverlayContainer } from '@angular/cdk/overlay';
import { provideTranslateService } from '@ngx-translate/core';
import { TaskViewCustomizerPanelComponent } from './task-view-customizer-panel.component';
import { TaskViewCustomizerService } from '../task-view-customizer.service';
import { TagService } from '../../tag/tag.service';
import { ProjectService } from '../../project/project.service';
import { GlobalConfigService } from '../../config/global-config.service';
import { WorkContextService } from '../../work-context/work-context.service';
import {
  DEFAULT_OPTIONS,
  FILTER_OPTION_TYPE,
  FILTER_SCHEDULE,
  FilterOption,
  GroupOption,
  OPTIONS,
  SortOption,
} from '../types';
import { T } from '../../../t.const';

@Component({
  standalone: true,
  imports: [TaskViewCustomizerPanelComponent, MatMenuTrigger],
  template: `
    <button [matMenuTriggerFor]="null">open</button>
    <task-view-customizer-panel></task-view-customizer-panel>
  `,
})
class HostComponent {
  readonly panel = viewChild.required(TaskViewCustomizerPanelComponent);
  readonly trigger = viewChild.required(MatMenuTrigger);
}

describe('TaskViewCustomizerPanelComponent', () => {
  let fixture: ComponentFixture<HostComponent>;
  let customizer: {
    selectedSort: WritableSignal<SortOption>;
    selectedGroup: WritableSignal<GroupOption>;
    selectedFilter: WritableSignal<FilterOption>;
    isCustomized: WritableSignal<boolean>;
    availableGroupOptions: () => GroupOption[];
    setSort: jasmine.Spy;
    setFilter: jasmine.Spy;
  };
  let overlay: HTMLElement;

  beforeEach(async () => {
    customizer = {
      selectedSort: signal<SortOption>(DEFAULT_OPTIONS.sort),
      selectedGroup: signal<GroupOption>(DEFAULT_OPTIONS.group),
      selectedFilter: signal<FilterOption>(DEFAULT_OPTIONS.filter),
      isCustomized: signal(false),
      availableGroupOptions: () => OPTIONS.group.list,
      setSort: jasmine.createSpy('setSort'),
      setFilter: jasmine.createSpy('setFilter'),
    };
    await TestBed.configureTestingModule({
      imports: [HostComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        { provide: TaskViewCustomizerService, useValue: customizer },
        {
          provide: TagService,
          useValue: {
            tagsNoMyDayAndNoListInTreeOrder: signal([{ id: 'work', title: 'Work' }]),
          },
        },
        {
          provide: ProjectService,
          useValue: { listInTreeOrder: signal([{ id: 'p1', title: 'Project' }]) },
        },
        {
          provide: GlobalConfigService,
          useValue: { appFeatures: signal({ isBoardsEnabled: true }) },
        },
        { provide: WorkContextService, useValue: {} },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(HostComponent);
    overlay = TestBed.inject(OverlayContainer).getContainerElement();
  });

  const cmp = (): TaskViewCustomizerPanelComponent => fixture.componentInstance.panel();
  const openMenuTexts = (): string[] => {
    fixture.detectChanges();
    const trigger = fixture.componentInstance.trigger();
    trigger.menu = cmp().menu;
    trigger.openMenu();
    fixture.detectChanges();
    return Array.from(overlay.querySelectorAll('[mat-menu-item]')).map(
      (el) => el.textContent?.trim() ?? '',
    );
  };

  it('shows grouping and "Reset all", but no "Save as view…" without customization', () => {
    const texts = openMenuTexts();
    expect(texts.some((t) => t.includes(T.F.TASK_VIEW.CUSTOMIZER.GROUP_BY))).toBeTrue();
    expect(texts.some((t) => t.includes(T.F.BOARDS.V.SAVE_AS_VIEW))).toBeFalse();
    expect(texts.some((t) => t.includes(T.F.TASK_VIEW.CUSTOMIZER.RESET_ALL))).toBeTrue();
  });

  it('shows "Save as view…" once a sort, group or filter is active', () => {
    customizer.isCustomized.set(true);
    const texts = openMenuTexts();
    expect(texts.some((t) => t.includes(T.F.BOARDS.V.SAVE_AS_VIEW))).toBeTrue();
  });

  it("writes the list's customizer state", () => {
    fixture.detectChanges();
    cmp().onFilterWithValue({
      filterType: FILTER_OPTION_TYPE.deadline,
      preset: FILTER_SCHEDULE.today,
    });
    expect(customizer.setFilter).toHaveBeenCalledOnceWith(
      jasmine.objectContaining({
        type: FILTER_OPTION_TYPE.deadline,
        preset: FILTER_SCHEDULE.today,
      }),
    );
  });

  it('updates tag and project exclusions independently', () => {
    fixture.detectChanges();
    cmp().addExcludedTag('work');
    expect(customizer.setFilter.calls.mostRecent().args[0]).toEqual({
      ...DEFAULT_OPTIONS.filter,
      excludedTagIds: ['work'],
    });

    customizer.selectedFilter.set({
      ...DEFAULT_OPTIONS.filter,
      excludedTagIds: ['work'],
    });
    cmp().addExcludedProject('p1');
    expect(customizer.setFilter.calls.mostRecent().args[0]).toEqual({
      ...DEFAULT_OPTIONS.filter,
      excludedTagIds: ['work'],
      excludedProjectIds: ['p1'],
    });

    customizer.selectedFilter.set({
      ...DEFAULT_OPTIONS.filter,
      excludedTagIds: ['work'],
      excludedProjectIds: ['p1'],
    });
    cmp().removeExcludedTag('work');
    expect(customizer.setFilter.calls.mostRecent().args[0]).toEqual({
      ...DEFAULT_OPTIONS.filter,
      excludedTagIds: undefined,
      excludedProjectIds: ['p1'],
    });
  });

  it('keeps exclusions when changing the include filter or clearing tag chips', () => {
    const exclusions = {
      excludedTagIds: ['work'],
      excludedProjectIds: ['p1'],
    };
    customizer.selectedFilter.set({ ...DEFAULT_OPTIONS.filter, ...exclusions });
    const priorityFilter: FilterOption = {
      ...DEFAULT_OPTIONS.filter,
      type: FILTER_OPTION_TYPE.priority,
      preset: '1',
    };

    fixture.detectChanges();
    cmp().onFilterSelect(priorityFilter);
    expect(customizer.setFilter.calls.mostRecent().args[0]).toEqual({
      ...priorityFilter,
      ...exclusions,
    });

    customizer.selectedFilter.set({
      ...DEFAULT_OPTIONS.filter,
      type: FILTER_OPTION_TYPE.tag,
      tagIds: ['work'],
      ...exclusions,
    });
    cmp().removeTagFilter('work');
    expect(customizer.setFilter.calls.mostRecent().args[0]).toEqual({
      ...DEFAULT_OPTIONS.filter,
      ...exclusions,
    });
  });
});
