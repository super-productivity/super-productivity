import { TestBed } from '@angular/core/testing';
import { signal, type WritableSignal } from '@angular/core';
import {
  CustomizedUndoneTasks,
  TaskViewCustomizerService,
} from './task-view-customizer.service';
import { Project } from '../project/project.model';
import { Tag } from '../tag/tag.model';
import { TaskWithSubTasks } from '../tasks/task.model';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { matchesTaskCriteria } from '../tasks/task-criteria/task-criteria';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../root-store/app-state/app-state.selectors';
import { selectAllProjects } from '../project/store/project.selectors';
import { getDbDateStr } from '../../util/get-db-date-str';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { map } from 'rxjs/operators';
import { WorkContextType } from '../work-context/work-context.model';
import { WorkContextService } from '../work-context/work-context.service';
import { selectAllTasksWithSubTasks } from '../tasks/store/task.selectors';
import { ProjectService } from '../project/project.service';
import { TagService } from '../tag/tag.service';
import { MenuTreeKind, MenuTreeTreeNode } from '../menu-tree/store/menu-tree.model';
import { MenuTreeService } from '../menu-tree/menu-tree.service';
import {
  DEFAULT_OPTIONS,
  FILTER_COMMON,
  FILTER_OPTION_TYPE,
  FILTER_PRIORITY,
  FILTER_SCHEDULE,
  FilterOption,
  GROUP_OPTION_TYPE,
  GroupOption,
  NO_TAG_GROUP_ID,
  SORT_OPTION_TYPE,
  SORT_ORDER,
  SortOption,
} from './types';
import { DateAdapter } from '@angular/material/core';
import { DEFAULT_FIRST_DAY_OF_WEEK, DEFAULT_LOCALE } from 'src/app/core/locale.constants';
import { LS } from '../../core/persistence/storage-keys.const';
import { LanguageService } from 'src/app/core/language/language.service';
import { TranslateService } from '@ngx-translate/core';
import { T } from '../../t.const';
import { getDateTimeFromClockString } from '../../util/get-date-time-from-clock-string';
import { parseDbDateStr } from '../../util/parse-db-date-str';

// The filter menu filters through the shared task-criteria module; this keeps
// the per-filter cases below as its parity test.
const filterTasks = (
  svc: TaskViewCustomizerService,
  tasks: TaskWithSubTasks[],
  filter: FilterOption,
): TaskWithSubTasks[] => {
  const criteria = svc['_toCriteria'](filter);
  const ctx = svc['_criteriaCtx']();
  return criteria
    ? tasks.filter((task) => matchesTaskCriteria(task, criteria, ctx))
    : tasks;
};
const applyFilter = (
  svc: TaskViewCustomizerService,
  tasks: TaskWithSubTasks[],
  type: FILTER_OPTION_TYPE | null,
  preset: string,
): TaskWithSubTasks[] =>
  filterTasks(svc, tasks, { type, preset, label: '' } as FilterOption);

describe('TaskViewCustomizerService', () => {
  let service: TaskViewCustomizerService;
  let projectTree: WritableSignal<MenuTreeTreeNode[]>;
  let mockWorkContextService: {
    activeWorkContextId: string | null;
    activeWorkContextType: WorkContextType | null;
    activeWorkContextTypeAndId$: Observable<{
      activeId: string;
      activeType: WorkContextType;
    }>;
    isActiveWorkContextProject$: Observable<boolean>;
    mainListTasks$: Observable<TaskWithSubTasks[]>;
    undoneTasks$: Observable<TaskWithSubTasks[]>;
  };
  let projectUpdateSpy: jasmine.Spy;
  let tagUpdateSpy: jasmine.Spy;
  // Stand-in for the sidebar (menu-tree) order. Defaults to identity so tags keep
  // their tagsInTreeOrder order; individual tests override it to assert a custom order.
  let menuTreeFlattenFn: (tags: Tag[]) => Tag[];
  // The service reads tags straight from this signal (TagService.tagsInTreeOrder).
  let tagsInTreeOrder: WritableSignal<Tag[]>;
  const mockLanguageService = { detect: () => DEFAULT_LOCALE };

  const todayStr = getDbDateStr(new Date());
  const tomorrow = new Date();
  tomorrow.setHours(9, 0, 0, 0);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = getDbDateStr(tomorrow);

  const mockProjects: Project[] = [
    { id: 'Project A', title: 'Project A' } as Project,
    { id: 'Project B', title: 'Project B' } as Project,
  ];
  const mockTags: Tag[] = [
    { id: 'Tag A', title: 'Tag A' } as Tag,
    { id: 'Tag B', title: 'Tag B' } as Tag,
  ];
  const mockTasks: TaskWithSubTasks[] = [
    {
      id: 'Alpha(Tag A)',
      title: 'Alpha',
      tagIds: ['Tag A'],
      projectId: 'Project A',
      dueDay: tomorrowStr,
      timeEstimate: 60000,
      timeSpentOnDay: { [tomorrowStr]: 60000 },
      created: 1,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 60000,
      isDone: false,
      attachments: [],
    },
    {
      id: 'Beta(Tag B)',
      title: 'Beta',
      tagIds: ['Tag B'],
      projectId: 'Project B',
      dueDay: todayStr,
      timeEstimate: 120000,
      timeSpentOnDay: { [todayStr]: 120000 },
      created: 2,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 120000,
      isDone: false,
      attachments: [],
    },
    {
      id: 'Third Task(Tag A, Tag B)',
      title: 'Third Task',
      tagIds: ['Tag A', 'Tag B'],
      projectId: '',
      dueDay: todayStr,
      timeEstimate: 120000,
      timeSpentOnDay: { [todayStr]: 120000 },
      created: 3,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 120000,
      isDone: false,
      attachments: [],
    },
    {
      id: 'Zebra(-)',
      title: 'Zebra',
      tagIds: [],
      projectId: 'Project A',
      dueDay: todayStr,
      timeEstimate: 0,
      timeSpentOnDay: { [todayStr]: 0 },
      created: 4,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 0,
      isDone: false,
      attachments: [],
    },
  ];

  beforeEach(() => {
    // Clear localStorage before each test
    localStorage.clear();
    menuTreeFlattenFn = (tags) => tags;

    mockWorkContextService = {
      activeWorkContextId: null,
      activeWorkContextType: null,
      activeWorkContextTypeAndId$: of({
        activeId: 'TODAY',
        activeType: WorkContextType.TAG,
      }),
      isActiveWorkContextProject$: of(false),
      mainListTasks$: of<TaskWithSubTasks[]>([]),
      undoneTasks$: of<TaskWithSubTasks[]>([]),
    };
    projectUpdateSpy = jasmine.createSpy('update');
    tagUpdateSpy = jasmine.createSpy('updateTag');
    const dateAdapter = jasmine.createSpyObj<DateAdapter<Date>>('DateAdapter', [], {
      getFirstDayOfWeek: () => DEFAULT_FIRST_DAY_OF_WEEK,
    });

    TestBed.configureTestingModule({
      providers: [
        {
          provide: LanguageService,
          useValue: mockLanguageService,
        },
        {
          provide: TranslateService,
          useValue: { instant: (k: string) => k },
        },
        TaskViewCustomizerService,
        { provide: DateAdapter, useValue: dateAdapter },
        { provide: WorkContextService, useValue: mockWorkContextService },
        { provide: ProjectService, useValue: { update: projectUpdateSpy } },
        {
          provide: TagService,
          useValue: {
            updateTag: tagUpdateSpy,
            tagsInTreeOrder: (tagsInTreeOrder = signal(mockTags)),
          },
        },
        {
          provide: MenuTreeService,
          useValue: {
            projectTree: (projectTree = signal<MenuTreeTreeNode[]>([])),
            buildTagListInTreeOrder: (tags: Tag[]) => menuTreeFlattenFn(tags),
          },
        },
        provideMockStore({
          selectors: [{ selector: selectAllProjects, value: mockProjects }],
        }),
      ],
    });
    service = TestBed.inject(TaskViewCustomizerService);
    (service as any)._allProjects = mockProjects;
  });

  it('should filter by tag name', () => {
    const filtered = applyFilter(service, mockTasks, FILTER_OPTION_TYPE.tag, 'Tag A');
    expect(filtered.length).toBe(2);
    expect(filtered[0].id).toBe('Alpha(Tag A)');
    expect(filtered[1].id).toBe('Third Task(Tag A, Tag B)');
  });

  it('should include every tag whose title contains the term', () => {
    // 'work' is a substring of both titles. Homework is first, so the old
    // find() returned only that tag and dropped the Work task.
    tagsInTreeOrder.set([
      { id: 'homework', title: 'Homework' } as Tag,
      { id: 'work', title: 'Work' } as Tag,
    ]);
    const tasks: TaskWithSubTasks[] = [
      { ...mockTasks[0], id: 'homework-task', tagIds: ['homework'] },
      { ...mockTasks[1], id: 'work-task', tagIds: ['work'] },
    ];

    const filtered = applyFilter(service, tasks, FILTER_OPTION_TYPE.tag, 'work');

    expect(filtered.map((task) => task.id)).toEqual(['homework-task', 'work-task']);
  });

  it('should return an empty task list when filtering by a tag that doesnt exist', () => {
    const filtered = applyFilter(service, mockTasks, FILTER_OPTION_TYPE.tag, 'Tag Three');
    expect(filtered.length).toBe(0);
  });

  it('should not filter when filtering with an empty tag input', () => {
    const filtered = applyFilter(service, mockTasks, FILTER_OPTION_TYPE.tag, '');
    expect(filtered.length).toBe(4);
  });

  it('should filter by NOT_SPECIFIED tag (no tags)', () => {
    const filtered = applyFilter(
      service,
      mockTasks,
      FILTER_OPTION_TYPE.tag,
      FILTER_COMMON.NOT_SPECIFIED,
    );
    expect(filtered.length).toBe(1);
  });

  it('should filter selected tag ids with OR and AND modes', () => {
    const byTagIds = (tagFilterMode?: 'OR' | 'AND'): TaskWithSubTasks[] =>
      filterTasks(service, mockTasks, {
        type: FILTER_OPTION_TYPE.tag,
        preset: null,
        label: '',
        tagIds: ['Tag A', 'Tag B'],
        tagFilterMode,
      });
    const orFiltered = byTagIds();
    const andFiltered = byTagIds('AND');

    expect(orFiltered).toHaveSize(3);
    expect(andFiltered.map((task) => task.id)).toEqual(['Third Task(Tag A, Tag B)']);
  });

  it('keeps tagIds and tagFilterMode when sanitizing a stored tag filter', () => {
    const sanitized = service['_sanitizeFilter']({
      type: FILTER_OPTION_TYPE.tag,
      preset: null,
      label: 'stale label',
      tagIds: ['Tag A', 'Tag B'],
      tagFilterMode: 'AND',
    });

    expect(sanitized.tagIds).toEqual(['Tag A', 'Tag B']);
    expect(sanitized.tagFilterMode).toBe('AND');
    expect(sanitized.preset).toBeNull();
    expect(sanitized.type).toBe(FILTER_OPTION_TYPE.tag);
    expect(sanitized.label).toBe(T.F.TASK_VIEW.CUSTOMIZER.FILTER_TAG);
  });

  // The tag title text input is gone, so a stored title would filter the list
  // with no chip to show or remove it
  it('drops a stored tag title filter from before tag ids', () => {
    const sanitized = service['_sanitizeFilter']({
      type: FILTER_OPTION_TYPE.tag,
      preset: 'work',
      label: 'stale label',
    });

    expect(sanitized).toEqual(DEFAULT_OPTIONS.filter);
  });

  it('keeps the "no tag" preset of a stored tag filter', () => {
    const sanitized = service['_sanitizeFilter']({
      type: FILTER_OPTION_TYPE.tag,
      preset: FILTER_COMMON.NOT_SPECIFIED,
      label: 'stale label',
    });

    expect(sanitized.type).toBe(FILTER_OPTION_TYPE.tag);
    expect(sanitized.preset).toBe(FILTER_COMMON.NOT_SPECIFIED);
  });

  describe('customizeUndoneTasks date filters follow the logical day', () => {
    it('re-filters when the logical day changes, without a task change', async () => {
      const store = TestBed.inject(MockStore);
      store.overrideSelector(selectTodayStr, '2026-10-30');
      store.overrideSelector(selectStartOfNextDayDiffMs, 0);
      store.refreshState();
      const tasks = [
        { ...mockTasks[0], id: 'thu', dueDay: '2026-10-30' },
        { ...mockTasks[1], id: 'fri', dueDay: '2026-10-31' },
      ] as TaskWithSubTasks[];
      service.setFilter({
        type: FILTER_OPTION_TYPE.scheduledDate,
        preset: FILTER_SCHEDULE.today,
        label: '',
      });
      const emissions: CustomizedUndoneTasks[] = [];
      TestBed.runInInjectionContext(() =>
        service.customizeUndoneTasks(of(tasks)),
      ).subscribe((result) => emissions.push(result));
      const settle = async (): Promise<string[]> => {
        TestBed.tick();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        return emissions[emissions.length - 1].list.map((task) => task.id);
      };
      expect(await settle()).toEqual(['thu']);

      store.overrideSelector(selectTodayStr, '2026-10-31');
      store.refreshState();
      expect(await settle()).toEqual(['fri']);
    });
  });

  describe('customizeUndoneTasks tag id filter', () => {
    const nextFrame = (): Promise<void> =>
      new Promise((resolve) => requestAnimationFrame(() => resolve()));

    const latestList = async (): Promise<string[]> => {
      const emissions: CustomizedUndoneTasks[] = [];
      TestBed.runInInjectionContext(() =>
        service.customizeUndoneTasks(of(mockTasks)),
      ).subscribe((result) => emissions.push(result));
      TestBed.tick();
      await nextFrame();
      return emissions[emissions.length - 1].list.map((task) => task.id);
    };

    it('treats a null preset with tag ids as an active AND filter', async () => {
      service.setFilter({
        type: FILTER_OPTION_TYPE.tag,
        preset: null,
        label: T.F.TASK_VIEW.CUSTOMIZER.FILTER_TAG,
        tagIds: ['Tag A', 'Tag B'],
        tagFilterMode: 'AND',
      });

      expect(await latestList()).toEqual(['Third Task(Tag A, Tag B)']);
    });

    it('ignores tag ids that no longer exist', async () => {
      service.setFilter({
        type: FILTER_OPTION_TYPE.tag,
        preset: null,
        label: T.F.TASK_VIEW.CUSTOMIZER.FILTER_TAG,
        tagIds: ['Tag A', 'deleted-tag'],
        tagFilterMode: 'AND',
      });

      expect(await latestList()).toEqual(['Alpha(Tag A)', 'Third Task(Tag A, Tag B)']);
    });
  });

  it('filters by folder id including nested projects and follows tree changes', async () => {
    const a = { k: MenuTreeKind.PROJECT, id: 'Project A' } as const;
    const b = { k: MenuTreeKind.PROJECT, id: 'Project B' } as const;
    const client = { k: MenuTreeKind.FOLDER, id: 'client', name: 'Acme' } as const;
    const work = { k: MenuTreeKind.FOLDER, id: 'work', name: 'Work' } as const;
    const tasks = [...mockTasks, { ...mockTasks[0], projectId: 'Personal' }];
    projectTree.set([
      { ...work, children: [a, { ...client, children: [b] }] },
      { ...work, id: 'other', children: [{ k: MenuTreeKind.PROJECT, id: 'Personal' }] },
    ]);
    service.setFilter({ type: FILTER_OPTION_TYPE.folder, label: '', preset: 'work' });
    let visible: string[] = [];
    TestBed.runInInjectionContext(() =>
      service.customizeUndoneTasks(of(tasks)),
    ).subscribe(({ list }) => (visible = list.map((task) => task.projectId)));
    const settle = async (): Promise<string[]> => {
      TestBed.tick();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      return visible;
    };
    expect(await settle()).toEqual(['Project A', 'Project B', 'Project A']);
    expect(applyFilter(service, tasks, FILTER_OPTION_TYPE.folder, 'client')).toEqual([
      mockTasks[1],
    ]);
    const { board } = service.buildViewFromList(
      { type: WorkContextType.TAG, id: 'TODAY', title: 'Today', taskIds: [] },
      tasks,
    );
    expect(board.title).toBe('Work');
    expect(board.panels[0].projectIds).toEqual(['Project A', 'Project B']);
    projectTree.set([{ ...work, name: 'Office', children: [a] }, b]);
    expect(await settle()).toEqual(['Project A', 'Project A']);
    projectTree.set([{ ...work, children: [] }]);
    expect(await settle()).toEqual([]);
    projectTree.set([]);
    expect(await settle()).toEqual(tasks.map((t) => t.projectId));
  });

  it('should filter by project name', () => {
    (service as any)._allProjects = [
      ...mockProjects,
      { id: 'Project B Extra', title: 'Project B Extra' } as Project,
    ];
    const tasks = [
      ...mockTasks,
      { ...mockTasks[1], id: 'Beta Extra', projectId: 'Project B Extra' },
    ];
    const filtered = applyFilter(service, tasks, FILTER_OPTION_TYPE.project, 'Project B');
    expect(filtered.map((task) => task.id)).toEqual(['Beta(Tag B)', 'Beta Extra']);
  });

  it('should filter by schedule date', () => {
    const filtered = applyFilter(
      service,
      mockTasks,
      FILTER_OPTION_TYPE.scheduledDate,
      FILTER_SCHEDULE.tomorrow,
    );
    expect(filtered.length).toBe(1);
    expect(filtered[0].id).toBe('Alpha(Tag A)');
  });

  it('should filter by NOT_SPECIFIED schedule date (no schedule date)', () => {
    const filtered = applyFilter(
      service,
      mockTasks,
      FILTER_OPTION_TYPE.scheduledDate,
      FILTER_COMMON.NOT_SPECIFIED,
    );
    expect(filtered.length).toBe(0);
  });

  it('should filter by NOT_SPECIFIED timeSpent (no timeSpent)', () => {
    const filtered = applyFilter(
      service,
      mockTasks,
      FILTER_OPTION_TYPE.timeSpent,
      FILTER_COMMON.NOT_SPECIFIED,
    );
    expect(filtered.length).toBe(1);
  });

  it('should filter by NOT_SPECIFIED estimatedTime (no estimatedTime)', () => {
    const filtered = applyFilter(
      service,
      mockTasks,
      FILTER_OPTION_TYPE.estimatedTime,
      FILTER_COMMON.NOT_SPECIFIED,
    );
    expect(filtered.length).toBe(1);
  });

  it('should filter by priority', () => {
    const tasks: TaskWithSubTasks[] = [
      { ...mockTasks[0], id: 'high', priority: 3 },
      { ...mockTasks[1], id: 'medium', priority: 2 },
      { ...mockTasks[2], id: 'high-2', priority: 'high' },
      { ...mockTasks[3], id: 'none' },
    ];

    const filtered = applyFilter(
      service,
      tasks,
      FILTER_OPTION_TYPE.priority,
      FILTER_PRIORITY.high,
    );

    expect(filtered.map((task) => task.id)).toEqual(['high', 'high-2']);
  });

  it('should filter by NOT_SPECIFIED priority (no priority)', () => {
    const tasks: TaskWithSubTasks[] = [
      { ...mockTasks[0], id: 'undefined-priority' },
      { ...mockTasks[1], id: 'null-priority', priority: null },
      { ...mockTasks[2], id: 'low', priority: 'low' },
    ];

    const filtered = applyFilter(
      service,
      tasks,
      FILTER_OPTION_TYPE.priority,
      FILTER_COMMON.NOT_SPECIFIED,
    );

    expect(filtered.map((task) => task.id)).toEqual([
      'undefined-priority',
      'null-priority',
    ]);
  });

  it('should sort by name', () => {
    const sorted = {
      asc: service['applySort'](mockTasks, SORT_OPTION_TYPE.name),
      desc: service['applySort'](mockTasks, SORT_OPTION_TYPE.name, SORT_ORDER.DESC),
    };

    expect(sorted.asc[0].title).toBe('Alpha');
    expect(sorted.asc[1].title).toBe('Beta');
    expect(sorted.desc[0].title).toBe('Zebra');
    expect(sorted.desc[1].title).toBe('Third Task');
  });

  it('should sort by priority with stable equal-rank ordering', () => {
    const tasks: TaskWithSubTasks[] = [
      { ...mockTasks[0], id: 'none' },
      { ...mockTasks[1], id: 'low', priority: 'low' },
      { ...mockTasks[2], id: 'medium-first', priority: 2 },
      { ...mockTasks[3], id: 'high', priority: 3 },
      { ...mockTasks[0], id: 'medium-second', priority: 'medium' },
    ];

    const asc = service['applySort'](tasks, SORT_OPTION_TYPE.priority);
    const desc = service['applySort'](tasks, SORT_OPTION_TYPE.priority, SORT_ORDER.DESC);

    expect(asc.map((task) => task.id)).toEqual([
      'high',
      'medium-first',
      'medium-second',
      'low',
      'none',
    ]);
    expect(desc.map((task) => task.id)).toEqual([
      'none',
      'low',
      'medium-first',
      'medium-second',
      'high',
    ]);
  });

  it('should place date-only tasks after timed tasks on the same scheduled day', () => {
    const scheduledAt = (day: string, time: string): number =>
      getDateTimeFromClockString(time, parseDbDateStr(day));
    const tasks: TaskWithSubTasks[] = [
      { ...mockTasks[1], id: 'today-date-only', dueDay: todayStr },
      {
        ...mockTasks[0],
        id: 'tomorrow-timed',
        dueDay: undefined,
        dueWithTime: scheduledAt(tomorrowStr, '08:00'),
      },
      {
        ...mockTasks[2],
        id: 'today-late',
        dueDay: undefined,
        dueWithTime: scheduledAt(todayStr, '23:00'),
      },
      {
        ...mockTasks[3],
        id: 'today-early',
        dueDay: undefined,
        dueWithTime: scheduledAt(todayStr, '09:00'),
      },
    ];

    const asc = service['applySort'](
      tasks,
      SORT_OPTION_TYPE.scheduledDate,
      SORT_ORDER.ASC,
    );
    const desc = service['applySort'](
      tasks,
      SORT_OPTION_TYPE.scheduledDate,
      SORT_ORDER.DESC,
    );

    expect(asc.map((task) => task.id)).toEqual([
      'today-early',
      'today-late',
      'today-date-only',
      'tomorrow-timed',
    ]);
    expect(desc.map((task) => task.id)).toEqual([
      'tomorrow-timed',
      'today-date-only',
      'today-late',
      'today-early',
    ]);
  });

  it('should place date-only deadlines after timed deadlines on the same day', () => {
    const tasks: TaskWithSubTasks[] = [
      {
        ...mockTasks[0],
        id: 'timed-deadline',
        deadlineWithTime: getDateTimeFromClockString('09:00', parseDbDateStr(todayStr)),
      },
      {
        ...mockTasks[1],
        id: 'date-only-deadline',
        deadlineDay: todayStr,
      },
    ];

    const asc = service['applySort'](tasks, SORT_OPTION_TYPE.deadline, SORT_ORDER.ASC);
    const desc = service['applySort'](tasks, SORT_OPTION_TYPE.deadline, SORT_ORDER.DESC);

    expect(asc.map((task) => task.id)).toEqual(['timed-deadline', 'date-only-deadline']);
    expect(desc.map((task) => task.id)).toEqual(['date-only-deadline', 'timed-deadline']);
  });

  it('should sort numeric prefixes in title correctly', () => {
    const numericTasks: TaskWithSubTasks[] = [
      {
        id: 't1',
        title: '1 task',
        tagIds: [],
        projectId: 'Project A',
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 't2',
        title: '10 task',
        tagIds: [],
        projectId: 'Project A',
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 't3',
        title: '11 task',
        tagIds: [],
        projectId: 'Project A',
        created: 3,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 't4',
        title: '2 task',
        tagIds: [],
        projectId: 'Project A',
        created: 4,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 't5',
        title: '3 task',
        tagIds: [],
        projectId: 'Project A',
        created: 5,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
    ];

    const sorted = service['applySort'](numericTasks, SORT_OPTION_TYPE.name);

    expect(sorted.map((t) => t.title)).toEqual([
      '1 task',
      '2 task',
      '3 task',
      '10 task',
      '11 task',
    ]);
  });

  it('should sort by primary-tag sidebar order, keeping manual order within a tag', () => {
    tagsInTreeOrder.set([
      { id: 'Tag B', title: 'Tag B' } as Tag,
      { id: 'Tag A', title: 'Tag A' } as Tag,
    ]);
    const extra: TaskWithSubTasks[] = [
      {
        id: 'Aardvark(-)',
        title: 'Aardvark',
        tagIds: [],
        projectId: 'Project A',
        created: 4,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
    ];
    // Input order is deliberately anti-alphabetical within each tag group
    // (Third Task before Beta in Tag B; Zebra before Aardvark when untagged) so
    // the assertions fail under the old by-title tie-break, not just by luck.
    const arr: TaskWithSubTasks[] = [
      mockTasks[0], // Alpha (Tag A)
      mockTasks[2], // Third Task (Tag A, Tag B) -> primary Tag B
      mockTasks[1], // Beta (Tag B)
      mockTasks[3], // Zebra (untagged)
      ...extra, // Aardvark (untagged)
    ];

    const sorted = {
      asc: service['applySort'](arr, SORT_OPTION_TYPE.tag, SORT_ORDER.ASC),
      desc: service['applySort'](arr, SORT_OPTION_TYPE.tag, SORT_ORDER.DESC),
    };

    // Tag groups follow sidebar order ([Tag B, Tag A]) and flip with the
    // direction, but within a group the input (manual) order is preserved -
    // it does NOT re-sort by task title, so DESC is not a plain reverse.
    const resultAsc = [
      'Third Task(Tag A, Tag B)',
      'Beta(Tag B)',
      'Alpha(Tag A)',
      'Zebra(-)',
      'Aardvark(-)',
    ];
    const resultDesc = [
      'Zebra(-)',
      'Aardvark(-)',
      'Alpha(Tag A)',
      'Third Task(Tag A, Tag B)',
      'Beta(Tag B)',
    ];

    expect(sorted.asc.map((t) => t.id)).toEqual(resultAsc);
    expect(sorted.desc.map((t) => t.id)).toEqual(resultDesc);
  });

  it('should sort tasks with unknown tag ids after known tree-ordered tags', () => {
    tagsInTreeOrder.set([
      { id: 'Tag B', title: 'Tag B' } as Tag,
      { id: 'Tag A', title: 'Tag A' } as Tag,
    ]);
    const tasks: TaskWithSubTasks[] = [
      {
        id: 'unknown-tag',
        title: 'Unknown tag task',
        tagIds: ['missing-tag'],
        projectId: 'Project A',
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 'known-a',
        title: 'Known A task',
        tagIds: ['Tag A'],
        projectId: 'Project A',
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 'known-b',
        title: 'Known B task',
        tagIds: ['Tag B'],
        projectId: 'Project A',
        created: 3,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 'no-tag',
        title: 'No tag task',
        tagIds: [],
        projectId: 'Project A',
        created: 4,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
    ];

    const sorted = service['applySort'](tasks, SORT_OPTION_TYPE.tag, SORT_ORDER.ASC);

    expect(sorted.map((t) => t.id)).toEqual([
      'known-b',
      'known-a',
      'unknown-tag',
      'no-tag',
    ]);
  });

  it('should keep manual order for tasks with the same primary tag', () => {
    const samePrimary: TaskWithSubTasks[] = [
      {
        id: 'tA',
        title: 'Zed',
        tagIds: ['Tag A'],
        projectId: 'Project A',
        created: 10,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
      {
        id: 'tB',
        title: 'Alpha2',
        tagIds: ['Tag A'],
        projectId: 'Project A',
        created: 11,
        subTasks: [],
        subTaskIds: [],
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      },
    ];
    const asc = service['applySort'](samePrimary, SORT_OPTION_TYPE.tag, SORT_ORDER.ASC);
    const desc = service['applySort'](samePrimary, SORT_OPTION_TYPE.tag, SORT_ORDER.DESC);

    // Input order is preserved (tA="Zed" before tB="Alpha2") rather than re-sorted
    // by title, and the direction does not re-order within a tag: ASC === DESC.
    // (Under the old by-title tie-break these would differ: ASC=[tB,tA], DESC=[tA,tB].)
    expect(asc.map((t) => t.id)).toEqual(['tA', 'tB']);
    expect(desc.map((t) => t.id)).toEqual(['tA', 'tB']);
  });

  it('should group by tag', () => {
    tagsInTreeOrder.set([
      { id: 'Tag B', title: 'Tag B' } as Tag,
      { id: 'Tag A', title: 'Tag A' } as Tag,
    ]);
    const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.tag);
    expect(Object.keys(grouped)).toEqual(['Tag B', 'Tag A', 'No tag']);
    expect(grouped['Tag A'][0].id).toBe('Alpha(Tag A)');
    expect(grouped['Tag B'][0].id).toBe('Beta(Tag B)');
  });

  it('should group by project', () => {
    const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.project);
    expect(Object.keys(grouped)).toContain('Project A');
    expect(Object.keys(grouped)).toContain('Project B');
    expect(grouped['Project A'][0].id).toBe('Alpha(Tag A)');
    expect(grouped['Project B'][0].id).toBe('Beta(Tag B)');
  });

  it('should group by priority in high-to-low order with no-priority tasks last', () => {
    const tasks = [
      { ...mockTasks[0], id: 'low', priority: 1 },
      { ...mockTasks[0], id: 'low-string', priority: 'low' },
      { ...mockTasks[0], id: 'high-string', priority: 'high' },
      { ...mockTasks[0], id: 'medium', priority: 2 },
      { ...mockTasks[0], id: 'medium-string', priority: 'medium' },
      { ...mockTasks[0], id: 'none', priority: null },
      { ...mockTasks[0], id: 'high', priority: 3 },
    ] as TaskWithSubTasks[];

    const grouped = service['applyGrouping'](tasks, GROUP_OPTION_TYPE.priority);

    expect(service['_orderGroupKeys'](grouped, GROUP_OPTION_TYPE.priority)).toEqual([
      T.F.TASK.CMP.PRIORITY_HIGH,
      T.F.TASK.CMP.PRIORITY_MEDIUM,
      T.F.TASK.CMP.PRIORITY_LOW,
      T.F.TASK_VIEW.CUSTOMIZER.GROUP_PRIORITY_NONE,
    ]);
    expect(grouped[T.F.TASK.CMP.PRIORITY_HIGH].map((task) => task.id)).toEqual([
      'high-string',
      'high',
    ]);
    expect(grouped[T.F.TASK.CMP.PRIORITY_MEDIUM].map((task) => task.id)).toEqual([
      'medium',
      'medium-string',
    ]);
    expect(grouped[T.F.TASK.CMP.PRIORITY_LOW].map((task) => task.id)).toEqual([
      'low',
      'low-string',
    ]);
    expect(grouped[T.F.TASK_VIEW.CUSTOMIZER.GROUP_PRIORITY_NONE][0].id).toBe('none');
  });

  it('should group by tag with a task in two groups', () => {
    const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.tag);
    expect(Object.keys(grouped)).toContain('Tag A');
    expect(Object.keys(grouped)).toContain('Tag B');
    expect(grouped['Tag A'][0].id).toBe('Alpha(Tag A)');
    expect(grouped['Tag A'][1].id).toBe('Third Task(Tag A, Tag B)');
    expect(grouped['Tag B'][0].id).toBe('Beta(Tag B)');
    expect(grouped['Tag B'][1].id).toBe('Third Task(Tag A, Tag B)');
  });

  it('should merge distinct tags that share a title into a single group', () => {
    // Two different tag entities can carry the same title; their tasks must all
    // land in the single title-keyed bucket instead of one tag overwriting the
    // other (regression: the second tag used to clobber the first's tasks).
    tagsInTreeOrder.set([
      { id: 'work-1', title: 'Work' } as Tag,
      { id: 'work-2', title: 'Work' } as Tag,
    ]);
    const tasks = [
      { ...mockTasks[0], id: 'task-work-1', tagIds: ['work-1'] },
      { ...mockTasks[0], id: 'task-work-2', tagIds: ['work-2'] },
    ] as TaskWithSubTasks[];

    const grouped = service['applyGrouping'](tasks, GROUP_OPTION_TYPE.tag);

    expect(Object.keys(grouped)).toEqual(['Work']);
    expect(grouped['Work'].map((t) => t.id)).toEqual(['task-work-1', 'task-work-2']);
  });

  describe('group by tag inside a tag view (#9630)', () => {
    beforeEach(() => {
      tagsInTreeOrder.set([
        { id: 'Tag A', title: 'Tag A' } as Tag,
        { id: 'Tag B', title: 'Tag B' } as Tag,
      ]);
    });

    it('omits the active tag and puts tasks with no other tag into "No tag"', () => {
      mockWorkContextService.activeWorkContextId = 'Tag A';
      mockWorkContextService.activeWorkContextType = WorkContextType.TAG;

      const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.tag);

      expect(Object.keys(grouped)).toEqual(['Tag B', 'No tag']);
      expect(grouped['Tag B'].map((t) => t.id)).toEqual([
        'Beta(Tag B)',
        'Third Task(Tag A, Tag B)',
      ]);
      expect(grouped['No tag'].map((t) => t.id)).toEqual(['Alpha(Tag A)', 'Zebra(-)']);
    });

    it('keeps every tag group in a project view', () => {
      mockWorkContextService.activeWorkContextId = 'Tag A';
      mockWorkContextService.activeWorkContextType = WorkContextType.PROJECT;

      const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.tag);

      expect(Object.keys(grouped)).toEqual(['Tag A', 'Tag B', 'No tag']);
    });
  });

  it('should group by scheduledDate using dueDay', () => {
    const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.scheduledDate);
    expect(Object.keys(grouped)).toContain(todayStr);
    expect(Object.keys(grouped)).toContain(tomorrowStr);
    expect(grouped[tomorrowStr].length).toBe(1);
    expect(grouped[todayStr].length).toBe(3);
  });

  it('should group by scheduledDate using dueWithTime when dueDay is not set', () => {
    const tomorrowTimestamp = tomorrow.getTime();
    const taskWithTime: TaskWithSubTasks = {
      id: 'task-with-time',
      title: 'Task with time',
      tagIds: [],
      projectId: 'Project A',
      dueWithTime: tomorrowTimestamp,
      timeEstimate: 0,
      timeSpentOnDay: {},
      created: 5,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 0,
      isDone: false,
      attachments: [],
    };

    const tasksWithTimeTask = [...mockTasks, taskWithTime];
    const grouped = service['applyGrouping'](
      tasksWithTimeTask,
      GROUP_OPTION_TYPE.scheduledDate,
    );

    expect(Object.keys(grouped)).toContain(tomorrowStr);
    expect(grouped[tomorrowStr].length).toBe(2);
    expect(grouped[tomorrowStr].some((t) => t.id === 'task-with-time')).toBe(true);
  });

  it('should group tasks with no schedule into "No date" group', () => {
    const taskWithoutSchedule: TaskWithSubTasks = {
      id: 'task-no-date',
      title: 'Task without date',
      tagIds: [],
      projectId: 'Project A',
      timeEstimate: 0,
      timeSpentOnDay: {},
      created: 6,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 0,
      isDone: false,
      attachments: [],
    };

    const grouped = service['applyGrouping'](
      [taskWithoutSchedule],
      GROUP_OPTION_TYPE.scheduledDate,
    );
    expect(Object.keys(grouped)).toContain('No date');
    expect(grouped['No date'].length).toBe(1);
    expect(grouped['No date'][0].id).toBe('task-no-date');
  });

  describe('tag order matches the sidebar (issue #8400)', () => {
    beforeEach(() => {
      // Sidebar order that is intentionally NOT alphabetical: Tag B before Tag A.
      menuTreeFlattenFn = () => [mockTags[1], mockTags[0]];
    });

    it('should sort by tag following the sidebar order, not alphabetically', () => {
      const sorted = service['applySort'](
        mockTasks,
        SORT_OPTION_TYPE.tag,
        SORT_ORDER.ASC,
      );
      // Tag B leads the sidebar, so its task comes first; the multi-tag task is
      // placed by its highest-priority (lowest-index) tag, which is Tag B.
      expect(sorted.map((t) => t.id)).toEqual([
        'Beta(Tag B)',
        'Third Task(Tag A, Tag B)',
        'Alpha(Tag A)',
        'Zebra(-)',
      ]);
    });

    const orderGroupKeys = (
      grouped: Record<string, TaskWithSubTasks[]>,
      type: GroupOption['type'],
    ): string[] =>
      (
        service as unknown as {
          _orderGroupKeys: (
            g: Record<string, TaskWithSubTasks[]>,
            t: GroupOption['type'],
          ) => string[];
        }
      )._orderGroupKeys(grouped, type);

    it('should order tag group headers by sidebar order with untagged last', () => {
      service.selectedGroup.set({ type: GROUP_OPTION_TYPE.tag } as GroupOption);
      const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.tag);

      expect(orderGroupKeys(grouped, GROUP_OPTION_TYPE.tag)).toEqual([
        'Tag B',
        'Tag A',
        'No tag',
      ]);
    });

    it('should keep non-tag group headers in ascending order', () => {
      service.selectedGroup.set({ type: GROUP_OPTION_TYPE.project } as GroupOption);
      const grouped = service['applyGrouping'](mockTasks, GROUP_OPTION_TYPE.project);

      expect(orderGroupKeys(grouped, GROUP_OPTION_TYPE.project)).toEqual([
        'No project',
        'Project A',
        'Project B',
      ]);
    });
  });

  describe('groupTasksBySelectedGroup (overdue / later today panels)', () => {
    it('returns null without a grouping', () => {
      service.setGroup({ type: null, label: 'None' });
      expect(service.groupTasksBySelectedGroup(mockTasks)).toBeNull();
    });

    it('groups all tasks without dropping any', () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });
      const groups = service.groupTasksBySelectedGroup(mockTasks)!;
      expect(groups.map((g) => g.key)).toEqual(['Tag A', 'Tag B', 'No tag']);
      const grouped = new Set(groups.flatMap((g) => g.tasks));
      expect(mockTasks.every((t) => grouped.has(t))).toBe(true);
    });
  });

  describe('precomputed groups', () => {
    const nextFrame = (): Promise<void> =>
      new Promise((resolve) => requestAnimationFrame(() => resolve()));

    const collect = (tasks = mockTasks): { emissions: CustomizedUndoneTasks[] } => {
      const sink = { emissions: [] as CustomizedUndoneTasks[] };
      TestBed.runInInjectionContext(() =>
        service.customizeUndoneTasks(of(tasks)),
      ).subscribe((result) => sink.emissions.push(result));
      return sink;
    };

    const groupKeys = (result: CustomizedUndoneTasks | undefined): string[] =>
      (result?.groups ?? []).map((group) => group.key);

    // #11482: an empty first render made every row animate in, and a search
    // reveal measuring mid-animation left the task focused off-screen.
    it('emits the first customized result without waiting a frame', async () => {
      service.setSort({ type: SORT_OPTION_TYPE.name } as SortOption);
      const tasks$ = new BehaviorSubject<TaskWithSubTasks[]>(mockTasks);
      const emissions: CustomizedUndoneTasks[] = [];
      TestBed.runInInjectionContext(() => service.customizeUndoneTasks(tasks$)).subscribe(
        (result) => emissions.push(result),
      );
      TestBed.tick();
      expect(emissions.length).toBe(1);

      // Later updates keep the frame defer that batches context-switch bursts.
      tasks$.next(mockTasks.slice(1));
      TestBed.tick();
      expect(emissions.length).toBe(1);
      await nextFrame();
      expect(emissions.length).toBe(2);
    });

    it('emits tag groups in sidebar order with their retag targets', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();

      const result = sink.emissions[sink.emissions.length - 1];
      expect(
        result.groups!.map(({ key, tasks, tagId }) => ({ key, tasks, tagId })),
      ).toEqual([
        { key: 'Tag A', tasks: result.grouped!['Tag A'], tagId: 'Tag A' },
        { key: 'Tag B', tasks: result.grouped!['Tag B'], tagId: 'Tag B' },
        { key: 'No tag', tasks: result.grouped!['No tag'], tagId: NO_TAG_GROUP_ID },
      ]);
    });

    // #12310: dropping a task into a priority group sets that group's priority.
    it('emits priority groups with their priority as drop target', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.priority, label: 'Priority' });
      const sink = collect([
        { ...mockTasks[0], id: 'low', priority: 'low' },
        { ...mockTasks[1], id: 'none', priority: null },
        { ...mockTasks[2], id: 'high', priority: 3 },
      ] as TaskWithSubTasks[]);
      TestBed.tick();
      await nextFrame();

      const result = sink.emissions[sink.emissions.length - 1];
      expect(
        result.groups!.map(({ key, tagId, priority }) => [key, tagId, priority]),
      ).toEqual([
        [T.F.TASK.CMP.PRIORITY_HIGH, null, 3],
        [T.F.TASK.CMP.PRIORITY_LOW, null, 1],
        [T.F.TASK_VIEW.CUSTOMIZER.GROUP_PRIORITY_NONE, null, null],
      ]);
    });

    it('gives groups of other kinds no priority drop target', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();

      const groups = sink.emissions[sink.emissions.length - 1].groups!;
      expect(groups.length).toBeGreaterThan(0);
      expect(groups.every((group) => group.priority === undefined)).toBeTrue();
    });

    const newTaskFieldsByKey = (result: CustomizedUndoneTasks): [string, unknown][] =>
      (result.groups ?? []).map((group) => [
        group.key,
        group.newTaskPrefill?.fields ?? null,
      ]);

    it('gives tag groups their tag as new task field, none for "No tag"', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();

      expect(newTaskFieldsByKey(sink.emissions[sink.emissions.length - 1])).toEqual([
        ['Tag A', { tagIds: ['Tag A'] }],
        ['Tag B', { tagIds: ['Tag B'] }],
        ['No tag', null],
      ]);
    });

    it('flags a new task as hidden once its tag chip for the group is removed', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();

      const prefill =
        sink.emissions[sink.emissions.length - 1].groups![0].newTaskPrefill!;
      expect(prefill.isHidden({ tagIds: ['Tag A', 'Tag B'] })).toBeFalse();
      expect(prefill.isHidden({ tagIds: ['Tag B'] })).toBeTrue();
    });

    it('gives project groups the project of the group as new task field', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.project, label: 'Project' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();

      expect(newTaskFieldsByKey(sink.emissions[sink.emissions.length - 1])).toEqual([
        ['No project', null],
        ['Project A', { projectId: 'Project A' }],
        ['Project B', { projectId: 'Project B' }],
      ]);
    });

    it('gives scheduled date groups their day as new task due day', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.scheduledDate, label: 'Date' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();

      expect(newTaskFieldsByKey(sink.emissions[sink.emissions.length - 1])).toEqual([
        [todayStr, { dueDay: todayStr }],
        [tomorrowStr, { dueDay: tomorrowStr }],
      ]);
    });

    it('gives deadline groups their day as new task deadline, none without one', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.deadline, label: 'Deadline' });
      const sink = collect([
        { ...mockTasks[0], id: 'due', deadlineDay: todayStr },
        { ...mockTasks[1], id: 'open' },
      ]);
      TestBed.tick();
      await nextFrame();

      const pairs = newTaskFieldsByKey(sink.emissions[sink.emissions.length - 1]);
      expect(pairs).toContain([todayStr, { deadlineDay: todayStr }]);
      expect(pairs.filter(([key]) => key !== todayStr).map(([, v]) => v)).toEqual([null]);
    });

    // `null`, not `undefined`: `TaskMultiDragService.canDrop` only treats
    // `undefined` as a droppable list, so `undefined` here would let multi-select
    // drops into these groups strip the tasks' sections.
    it('emits non-tag groups in ascending order with a null retag target', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.project, label: 'Project' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();

      const result = sink.emissions[sink.emissions.length - 1];
      expect(groupKeys(result)).toEqual(['No project', 'Project A', 'Project B']);
      expect(result.groups!.every((group) => group.tagId === null)).toBeTrue();
    });

    // The group order used to be recomputed in the template on every change
    // detection pass. Now that it is computed in the stream, a sidebar reorder
    // must re-emit on its own — the tasks don't change.
    it('re-emits reordered groups when the sidebar tag order changes', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();
      expect(groupKeys(sink.emissions[sink.emissions.length - 1])).toEqual([
        'Tag A',
        'Tag B',
        'No tag',
      ]);

      tagsInTreeOrder.set([mockTags[1], mockTags[0]]);
      TestBed.tick();
      await nextFrame();

      expect(groupKeys(sink.emissions[sink.emissions.length - 1])).toEqual([
        'Tag B',
        'Tag A',
        'No tag',
      ]);
    });

    it('does not re-run for tag updates that keep order and titles', async () => {
      service.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });
      const sink = collect();
      TestBed.tick();
      await nextFrame();
      const count = sink.emissions.length;

      // e.g. a task reorder inside a tag only rewrites its taskIds
      tagsInTreeOrder.set(mockTags.map((tag) => ({ ...tag, taskIds: ['x'] })));
      TestBed.tick();
      await nextFrame();

      expect(sink.emissions.length).toBe(count);
    });
  });

  describe('_buildGroupTagIdByKey (drag-to-retag mapping)', () => {
    // Build a grouped record dynamically: bucket keys are tag titles, which
    // contain spaces and so can't be object-literal property names under the
    // naming-convention lint rule.
    const groupedOf = (...keys: string[]): Record<string, TaskWithSubTasks[]> =>
      Object.fromEntries(keys.map((k) => [k, []]));

    const build = (
      grouped: Record<string, TaskWithSubTasks[]>,
    ): Record<string, string | null> =>
      (
        service as unknown as {
          _buildGroupTagIdByKey: (
            g: Record<string, TaskWithSubTasks[]>,
          ) => Record<string, string | null>;
        }
      )._buildGroupTagIdByKey(grouped);

    it('maps each real tag-title group to its tagId', () => {
      tagsInTreeOrder.set(mockTags);
      const res = build(groupedOf('Tag A', 'Tag B'));
      expect(res['Tag A']).toBe('Tag A');
      expect(res['Tag B']).toBe('Tag B');
    });

    it('maps the No-tag bucket to the clear-tags sentinel and Unknown-tag to null', () => {
      tagsInTreeOrder.set(mockTags);
      const res = build(groupedOf('Tag A', 'No tag', 'Unknown tag'));
      expect(res['Tag A']).toBe('Tag A');
      expect(res['No tag']).toBe(NO_TAG_GROUP_ID);
      expect(res['Unknown tag']).toBeNull();
    });

    it('maps a title shared by multiple tags to null (ambiguous, cannot retag)', () => {
      tagsInTreeOrder.set([
        { id: 'id1', title: 'Dup' } as Tag,
        { id: 'id2', title: 'Dup' } as Tag,
        { id: 'id3', title: 'Unique' } as Tag,
      ]);
      const res = build(groupedOf('Dup', 'Unique'));
      expect(res['Dup']).toBeNull();
      expect(res['Unique']).toBe('id3');
    });

    it('prefers a real tag titled "No tag" over the clear-tags sentinel', () => {
      // Guards against silently clearing tags when a user names a tag "No tag".
      tagsInTreeOrder.set([{ id: 'real-no-tag', title: 'No tag' } as Tag]);
      const res = build(groupedOf('No tag'));
      expect(res['No tag']).toBe('real-no-tag');
    });
  });

  // === DEADLINE FILTER ===

  it('should filter by deadline today using deadlineDay', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-today',
        title: 'Due today',
        tagIds: [],
        projectId: '',
        deadlineDay: todayStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
      {
        id: 'dl-tomorrow',
        title: 'Due tomorrow',
        tagIds: [],
        projectId: '',
        deadlineDay: tomorrowStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const filtered = applyFilter(
      service,
      deadlineTasks,
      FILTER_OPTION_TYPE.deadline,
      FILTER_SCHEDULE.today,
    );
    expect(filtered.length).toBe(1);
    expect(filtered[0].id).toBe('dl-today');
  });

  it('should filter by deadline using deadlineWithTime when deadlineDay is not set', () => {
    const todayTimestamp = new Date().getTime();
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-with-time',
        title: 'Due today with time',
        tagIds: [],
        projectId: '',
        deadlineWithTime: todayTimestamp,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const filtered = applyFilter(
      service,
      deadlineTasks,
      FILTER_OPTION_TYPE.deadline,
      FILTER_SCHEDULE.today,
    );
    expect(filtered.length).toBe(1);
    expect(filtered[0].id).toBe('dl-with-time');
  });

  it('should filter by NOT_SPECIFIED deadline (no deadline)', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-set',
        title: 'Has deadline',
        tagIds: [],
        projectId: '',
        deadlineDay: todayStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
      {
        id: 'dl-none',
        title: 'No deadline',
        tagIds: [],
        projectId: '',
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const filtered = applyFilter(
      service,
      deadlineTasks,
      FILTER_OPTION_TYPE.deadline,
      FILTER_COMMON.NOT_SPECIFIED,
    );
    expect(filtered.length).toBe(1);
    expect(filtered[0].id).toBe('dl-none');
  });

  it('should filter by deadline tomorrow', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-today',
        title: 'Due today',
        tagIds: [],
        projectId: '',
        deadlineDay: todayStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
      {
        id: 'dl-tomorrow',
        title: 'Due tomorrow',
        tagIds: [],
        projectId: '',
        deadlineDay: tomorrowStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const filtered = applyFilter(
      service,
      deadlineTasks,
      FILTER_OPTION_TYPE.deadline,
      FILTER_SCHEDULE.tomorrow,
    );
    expect(filtered.length).toBe(1);
    expect(filtered[0].id).toBe('dl-tomorrow');
  });

  // === DEADLINE SORT ===

  it('should sort by deadline ASC', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-tomorrow',
        title: 'Due tomorrow',
        tagIds: [],
        projectId: '',
        deadlineDay: tomorrowStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
      {
        id: 'dl-today',
        title: 'Due today',
        tagIds: [],
        projectId: '',
        deadlineDay: todayStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const sorted = service['applySort'](
      deadlineTasks,
      SORT_OPTION_TYPE.deadline,
      SORT_ORDER.ASC,
    );
    expect(sorted[0].id).toBe('dl-today');
    expect(sorted[1].id).toBe('dl-tomorrow');
  });

  it('should sort by deadline DESC', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-today',
        title: 'Due today',
        tagIds: [],
        projectId: '',
        deadlineDay: todayStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
      {
        id: 'dl-tomorrow',
        title: 'Due tomorrow',
        tagIds: [],
        projectId: '',
        deadlineDay: tomorrowStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const sorted = service['applySort'](
      deadlineTasks,
      SORT_OPTION_TYPE.deadline,
      SORT_ORDER.DESC,
    );
    expect(sorted[0].id).toBe('dl-tomorrow');
    expect(sorted[1].id).toBe('dl-today');
  });

  it('should sort tasks without deadline to the end when sorting by deadline', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-none',
        title: 'No deadline',
        tagIds: [],
        projectId: '',
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
      {
        id: 'dl-today',
        title: 'Due today',
        tagIds: [],
        projectId: '',
        deadlineDay: todayStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const sorted = service['applySort'](
      deadlineTasks,
      SORT_OPTION_TYPE.deadline,
      SORT_ORDER.ASC,
    );
    expect(sorted[0].id).toBe('dl-today');
    expect(sorted[1].id).toBe('dl-none');
  });

  // === DEADLINE GROUPING ===

  it('should group by deadline using deadlineDay', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-today',
        title: 'Due today',
        tagIds: [],
        projectId: '',
        deadlineDay: todayStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
      {
        id: 'dl-tomorrow',
        title: 'Due tomorrow',
        tagIds: [],
        projectId: '',
        deadlineDay: tomorrowStr,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 2,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const grouped = service['applyGrouping'](deadlineTasks, GROUP_OPTION_TYPE.deadline);
    expect(Object.keys(grouped)).toContain(todayStr);
    expect(Object.keys(grouped)).toContain(tomorrowStr);
    expect(grouped[todayStr].length).toBe(1);
    expect(grouped[tomorrowStr].length).toBe(1);
  });

  it('should group by deadline using deadlineWithTime when deadlineDay is not set', () => {
    const tomorrowTimestamp = tomorrow.getTime();
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-with-time',
        title: 'Due tomorrow with time',
        tagIds: [],
        projectId: '',
        deadlineWithTime: tomorrowTimestamp,
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const grouped = service['applyGrouping'](deadlineTasks, GROUP_OPTION_TYPE.deadline);
    expect(Object.keys(grouped)).toContain(tomorrowStr);
    expect(grouped[tomorrowStr].length).toBe(1);
  });

  it('should group tasks without deadline into translated fallback group', () => {
    const deadlineTasks: TaskWithSubTasks[] = [
      {
        id: 'dl-none',
        title: 'No deadline task',
        tagIds: [],
        projectId: '',
        timeEstimate: 0,
        timeSpentOnDay: {},
        created: 1,
        subTasks: [],
        subTaskIds: [],
        timeSpent: 0,
        isDone: false,
        attachments: [],
      },
    ];

    const grouped = service['applyGrouping'](deadlineTasks, GROUP_OPTION_TYPE.deadline);
    // The mock TranslateService returns the key as-is
    expect(Object.keys(grouped)).toContain('F.TASK_VIEW.CUSTOMIZER.GROUP_DEADLINE_NONE');
    expect(grouped['F.TASK_VIEW.CUSTOMIZER.GROUP_DEADLINE_NONE'].length).toBe(1);
  });

  it('should reset all customizer values to default', () => {
    service.selectedSort.set({ type: SORT_OPTION_TYPE.name } as SortOption);
    service.selectedGroup.set({ type: GROUP_OPTION_TYPE.tag } as GroupOption);
    service.selectedFilter.set({
      type: FILTER_OPTION_TYPE.project,
      preset: 'something',
    } as FilterOption);

    service.resetAll();

    expect(service.selectedSort()).toEqual(DEFAULT_OPTIONS.sort);
    expect(service.selectedGroup()).toEqual(DEFAULT_OPTIONS.group);
    expect(service.selectedFilter()).toEqual(DEFAULT_OPTIONS.filter);
  });

  describe('saveSort', () => {
    const createTask = (
      id: string,
      title: string,
      projectId: string | null = 'project-sort',
    ): TaskWithSubTasks =>
      ({
        id,
        title,
        projectId: projectId ?? undefined,
        tagIds: [],
        subTasks: [],
        subTaskIds: [],
        created: 0,
        timeEstimate: 0,
        timeSpent: 0,
        timeSpentOnDay: {},
        isDone: false,
        attachments: [],
      }) as TaskWithSubTasks;

    beforeEach(() => {
      projectUpdateSpy.calls.reset();
      tagUpdateSpy.calls.reset();
      service.resetAll();
    });

    it('should save the sorted order for a project context as default', async () => {
      const taskA = createTask('a', 'Alpha');
      const taskB = createTask('b', 'Bravo');

      mockWorkContextService.activeWorkContextId = 'project-sort';
      mockWorkContextService.activeWorkContextType = WorkContextType.PROJECT;
      mockWorkContextService.mainListTasks$ = of<TaskWithSubTasks[]>([taskB, taskA]);
      mockWorkContextService.undoneTasks$ = of<TaskWithSubTasks[]>([taskB, taskA]);

      service.setSort({
        type: SORT_OPTION_TYPE.name,
        order: SORT_ORDER.ASC,
      } as SortOption);

      const expectedFilter = {
        type: FILTER_OPTION_TYPE.tag,
        preset: 'Tag A',
      } as FilterOption;
      service.setFilter(expectedFilter);

      const expectedGroup = { type: GROUP_OPTION_TYPE.project } as GroupOption;
      service.setGroup(expectedGroup);

      await service.saveSort();

      expect(projectUpdateSpy).toHaveBeenCalledTimes(1);
      expect(projectUpdateSpy).toHaveBeenCalledWith('project-sort', {
        taskIds: ['a', 'b'],
      });
      expect(tagUpdateSpy).not.toHaveBeenCalled();

      // Sort should set to default after saving, as the order is now persisted in the project
      expect(service.selectedSort()).toEqual(DEFAULT_OPTIONS.sort);

      // Filter and group should NOT be reset
      expect(service.selectedFilter()).toEqual(expectedFilter);
      expect(service.selectedGroup()).toEqual(expectedGroup);
    });

    it('should save the sorted order for a tag context as default', async () => {
      const taskA = createTask('a', 'Alpha', null);
      const taskB = createTask('b', 'Bravo', null);

      mockWorkContextService.activeWorkContextId = 'tag-sort';
      mockWorkContextService.activeWorkContextType = WorkContextType.TAG;
      mockWorkContextService.mainListTasks$ = of<TaskWithSubTasks[]>([taskB, taskA]);
      mockWorkContextService.undoneTasks$ = of<TaskWithSubTasks[]>([taskB, taskA]);

      service.setSort({ type: SORT_OPTION_TYPE.name } as SortOption);

      await service.saveSort();

      expect(tagUpdateSpy).toHaveBeenCalledTimes(1);
      expect(tagUpdateSpy).toHaveBeenCalledWith('tag-sort', {
        taskIds: ['a', 'b'],
      });
      expect(projectUpdateSpy).not.toHaveBeenCalled();
      expect(service.selectedSort()).toEqual(DEFAULT_OPTIONS.sort);
    });

    it('should skip saving when no tasks available', async () => {
      mockWorkContextService.activeWorkContextId = 'project-sort';
      mockWorkContextService.activeWorkContextType = WorkContextType.PROJECT;
      mockWorkContextService.mainListTasks$ = of<TaskWithSubTasks[]>([]);
      mockWorkContextService.undoneTasks$ = of<TaskWithSubTasks[]>([]);

      service.setSort({ type: SORT_OPTION_TYPE.name } as SortOption);

      await service.saveSort();

      expect(projectUpdateSpy).not.toHaveBeenCalled();
      expect(tagUpdateSpy).not.toHaveBeenCalled();
      expect(service.selectedSort()).toEqual(DEFAULT_OPTIONS.sort);
    });
  });

  describe('per-context localStorage persistence (issue #7262)', () => {
    const savedSort: SortOption = {
      type: SORT_OPTION_TYPE.name,
      order: SORT_ORDER.ASC,
      label: 'Name',
    };
    const savedGroup: GroupOption = { type: GROUP_OPTION_TYPE.tag, label: 'Tag' };
    const savedFilter: FilterOption = {
      type: FILTER_OPTION_TYPE.tag,
      preset: null,
      tagIds: ['Tag A'],
      label: 'Tag',
    };
    const restoredSavedFilter: FilterOption = {
      ...savedFilter,
      label: T.F.TASK_VIEW.CUSTOMIZER.FILTER_TAG,
    };

    const buildService = (
      ctx$: Observable<{ activeId: string; activeType: WorkContextType }>,
    ): TaskViewCustomizerService => {
      TestBed.resetTestingModule();
      const dateAdapter = jasmine.createSpyObj<DateAdapter<Date>>('DateAdapter', [], {
        getFirstDayOfWeek: () => DEFAULT_FIRST_DAY_OF_WEEK,
      });
      TestBed.configureTestingModule({
        providers: [
          TaskViewCustomizerService,
          { provide: LanguageService, useValue: mockLanguageService },
          { provide: TranslateService, useValue: { instant: (k: string) => k } },
          { provide: DateAdapter, useValue: dateAdapter },
          {
            provide: WorkContextService,
            useValue: {
              activeWorkContextId: null,
              activeWorkContextType: null,
              activeWorkContextTypeAndId$: ctx$,
              isActiveWorkContextProject$: ctx$.pipe(
                map(({ activeType }) => activeType === WorkContextType.PROJECT),
              ),
              mainListTasks$: of<TaskWithSubTasks[]>([]),
              undoneTasks$: of<TaskWithSubTasks[]>([]),
            },
          },
          { provide: ProjectService, useValue: { update: projectUpdateSpy } },
          {
            provide: TagService,
            useValue: {
              updateTag: tagUpdateSpy,
              tagsInTreeOrder: (tagsInTreeOrder = signal(mockTags)),
            },
          },
          {
            provide: MenuTreeService,
            useValue: { buildTagListInTreeOrder: (tags: Tag[]) => tags },
          },
          provideMockStore({
            selectors: [{ selector: selectAllProjects, value: mockProjects }],
          }),
        ],
      });
      return TestBed.inject(TaskViewCustomizerService);
    };

    it('should initialize with default values when localStorage is empty', () => {
      expect(service.selectedSort()).toEqual(DEFAULT_OPTIONS.sort);
      expect(service.selectedGroup()).toEqual(DEFAULT_OPTIONS.group);
      expect(service.selectedFilter()).toEqual(DEFAULT_OPTIONS.filter);
    });

    it('should restore state for the active context from localStorage on init', () => {
      const todayKey = `${WorkContextType.TAG}:TODAY`;
      localStorage.setItem(
        LS.TASK_VIEW_CUSTOMIZER_BY_CONTEXT,
        JSON.stringify({
          [todayKey]: {
            sort: savedSort,
            group: savedGroup,
            filter: savedFilter,
          },
        }),
      );

      const newService = buildService(
        of({ activeId: 'TODAY', activeType: WorkContextType.TAG }),
      );

      expect(newService.selectedSort()).toEqual(savedSort);
      expect(newService.selectedGroup()).toEqual(savedGroup);
      expect(newService.selectedFilter()).toEqual(restoredSavedFilter);
    });

    it('should load defaults for a context with no saved state', () => {
      const projectAKey = `${WorkContextType.PROJECT}:Project A`;
      localStorage.setItem(
        LS.TASK_VIEW_CUSTOMIZER_BY_CONTEXT,
        JSON.stringify({
          [projectAKey]: {
            sort: savedSort,
            group: savedGroup,
            filter: savedFilter,
          },
        }),
      );

      const newService = buildService(
        of({ activeId: 'TODAY', activeType: WorkContextType.TAG }),
      );

      expect(newService.selectedSort()).toEqual(DEFAULT_OPTIONS.sort);
      expect(newService.selectedGroup()).toEqual(DEFAULT_OPTIONS.group);
      expect(newService.selectedFilter()).toEqual(DEFAULT_OPTIONS.filter);
    });

    for (const [legacy, numeric] of [
      ['high', 3],
      ['medium', 2],
      ['low', 1],
    ] as const) {
      it(`restores the saved ${legacy} priority preset for both task encodings`, () => {
        localStorage.setItem(
          LS.TASK_VIEW_CUSTOMIZER_BY_CONTEXT,
          JSON.stringify({
            ['TAG:TODAY']: {
              filter: { type: FILTER_OPTION_TYPE.priority, preset: legacy },
            },
          }),
        );
        const newService = buildService(
          of({ activeId: 'TODAY', activeType: WorkContextType.TAG }),
        );
        const filter = newService.selectedFilter();
        expect(filter.preset).toBe(String(numeric));
        expect(filter.label).toBe(T.F.TASK_VIEW.CUSTOMIZER.FILTER_PRIORITY);
        const candidates: TaskWithSubTasks[] = [
          { ...mockTasks[0], id: 'legacy', priority: legacy },
          { ...mockTasks[1], id: 'numeric', priority: numeric },
          { ...mockTasks[2], id: 'none', priority: null },
        ];
        expect(
          applyFilter(newService, candidates, filter.type, filter.preset!).map(
            (t) => t.id,
          ),
        ).toEqual(['legacy', 'numeric']);
      });
    }

    it('should persist per-context state when options change', (done) => {
      service.setFilter(savedFilter);

      setTimeout(() => {
        const stored = localStorage.getItem(LS.TASK_VIEW_CUSTOMIZER_BY_CONTEXT);
        expect(stored).toBeTruthy();
        const parsed = JSON.parse(stored!);
        expect(parsed[`${WorkContextType.TAG}:TODAY`].filter).toEqual(savedFilter);
        done();
      }, 50);
    });

    it('should load/save separately per context on switch and restore on return', (done) => {
      const ctx$ = new BehaviorSubject<{
        activeId: string;
        activeType: WorkContextType;
      }>({ activeId: 'TODAY', activeType: WorkContextType.TAG });
      const newService = buildService(ctx$.asObservable());

      newService.setFilter(savedFilter);

      setTimeout(() => {
        // Switch to Project A — should load defaults (no saved state)
        ctx$.next({ activeId: 'Project A', activeType: WorkContextType.PROJECT });
        expect(newService.selectedFilter()).toEqual(DEFAULT_OPTIONS.filter);

        // Return to TODAY — saved filter should be restored
        ctx$.next({ activeId: 'TODAY', activeType: WorkContextType.TAG });
        expect(newService.selectedFilter()).toEqual(restoredSavedFilter);
        done();
      }, 50);
    });

    it('should fallback to defaults when localStorage contains invalid JSON', () => {
      localStorage.setItem(LS.TASK_VIEW_CUSTOMIZER_BY_CONTEXT, 'invalid json{');

      const newService = buildService(
        of({ activeId: 'TODAY', activeType: WorkContextType.TAG }),
      );

      expect(newService.selectedSort()).toEqual(DEFAULT_OPTIONS.sort);
      expect(newService.selectedGroup()).toEqual(DEFAULT_OPTIONS.group);
      expect(newService.selectedFilter()).toEqual(DEFAULT_OPTIONS.filter);
    });
  });

  describe('customizeUndoneTasks respects current work context (issue #7279)', () => {
    const projectATask: TaskWithSubTasks = {
      id: 'project-a-task',
      title: 'Project A Task',
      tagIds: ['Tag A'],
      projectId: 'Project A',
      timeEstimate: 0,
      timeSpentOnDay: {},
      created: 1,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 0,
      isDone: false,
      attachments: [],
    } as TaskWithSubTasks;

    const projectBTask: TaskWithSubTasks = {
      id: 'project-b-task',
      title: 'Project B Task',
      tagIds: ['Tag B'],
      projectId: 'Project B',
      timeEstimate: 0,
      timeSpentOnDay: {},
      created: 2,
      subTasks: [],
      subTaskIds: [],
      timeSpent: 0,
      isDone: false,
      attachments: [],
    } as TaskWithSubTasks;

    const allProjects: Project[] = [
      { id: 'Project A', title: 'Project A', backlogTaskIds: [] } as unknown as Project,
      { id: 'Project B', title: 'Project B', backlogTaskIds: [] } as unknown as Project,
    ];

    let testService: TaskViewCustomizerService;

    beforeEach(() => {
      localStorage.clear();

      TestBed.resetTestingModule();
      const dateAdapter = jasmine.createSpyObj<DateAdapter<Date>>('DateAdapter', [], {
        getFirstDayOfWeek: () => DEFAULT_FIRST_DAY_OF_WEEK,
      });

      mockWorkContextService = {
        activeWorkContextId: 'Project A',
        activeWorkContextType: WorkContextType.PROJECT,
        activeWorkContextTypeAndId$: of({
          activeId: 'Project A',
          activeType: WorkContextType.PROJECT,
        }),
        isActiveWorkContextProject$: of(true),
        mainListTasks$: of<TaskWithSubTasks[]>([projectATask]),
        undoneTasks$: of<TaskWithSubTasks[]>([projectATask]),
      };

      TestBed.configureTestingModule({
        providers: [
          TaskViewCustomizerService,
          {
            provide: LanguageService,
            useValue: mockLanguageService,
          },
          {
            provide: TranslateService,
            useValue: { instant: (k: string) => k },
          },
          { provide: DateAdapter, useValue: dateAdapter },
          { provide: WorkContextService, useValue: mockWorkContextService },
          { provide: ProjectService, useValue: { update: projectUpdateSpy } },
          {
            provide: TagService,
            useValue: {
              updateTag: tagUpdateSpy,
              tagsInTreeOrder: (tagsInTreeOrder = signal(mockTags)),
            },
          },
          {
            provide: MenuTreeService,
            useValue: { buildTagListInTreeOrder: (tags: Tag[]) => tags },
          },
          provideMockStore({
            selectors: [
              { selector: selectAllProjects, value: allProjects },
              {
                selector: selectAllTasksWithSubTasks,
                value: [projectATask, projectBTask],
              },
            ],
          }),
        ],
      });
      testService = TestBed.inject(TaskViewCustomizerService);
      (testService as any)._allProjects = allProjects;
    });

    it('should only group tasks from the current project when group by tag is selected', (done) => {
      // User is in Project A — undoneTasks$ only has Project A's task
      const contextUndoneTasks$ = of<TaskWithSubTasks[]>([projectATask]);

      testService.setGroup({ type: GROUP_OPTION_TYPE.tag, label: 'Tag' });

      const result$ = TestBed.runInInjectionContext(() =>
        testService.customizeUndoneTasks(contextUndoneTasks$),
      );

      requestAnimationFrame(() => {
        result$.subscribe((result) => {
          expect(result.grouped).toBeDefined();
          // Project B's task must NOT leak into the view
          expect(result.list.map((t) => t.id)).toEqual(['project-a-task']);
          expect(Object.keys(result.grouped!)).toEqual(['Tag A']);
          expect(result.grouped!['Tag A']?.length).toBe(1);
          expect(result.grouped!['Tag A']?.[0].id).toBe('project-a-task');
          // Tag grouping emits the retag id-map.
          expect(result.groupTagIdByKey).toBeDefined();
          expect(result.groupTagIdByKey!['Tag A']).toBe('Tag A');
          done();
        });
      });
    });

    it('should only group tasks from the current project when group by project is selected', (done) => {
      // Edge case: even though the panel hides this option in a project context,
      // the service must still scope to the current context if it's set.
      const contextUndoneTasks$ = of<TaskWithSubTasks[]>([projectATask]);

      testService.setGroup({ type: GROUP_OPTION_TYPE.project, label: 'Project' });

      const result$ = TestBed.runInInjectionContext(() =>
        testService.customizeUndoneTasks(contextUndoneTasks$),
      );

      requestAnimationFrame(() => {
        result$.subscribe((result) => {
          expect(result.grouped).toBeDefined();
          const groupKeys = Object.keys(result.grouped!);
          expect(groupKeys).toEqual(['Project A']);
          expect(groupKeys).not.toContain('Project B');
          // The retag id-map is tag-grouping-only.
          expect(result.groupTagIdByKey).toBeUndefined();
          done();
        });
      });
    });
  });

  describe('collapsedGroupIds', () => {
    it('should toggle group expansion', () => {
      service.toggleGroupExpansion('group1');
      expect(service.collapsedGroupIds()).toContain('group1');
      service.toggleGroupExpansion('group1');
      expect(service.collapsedGroupIds()).not.toContain('group1');
    });

    it('should persist collapsedGroupIds to localStorage', (done) => {
      service.toggleGroupExpansion('group2');

      // The effect is async, so we wait a bit
      setTimeout(() => {
        const stored = JSON.parse(
          localStorage.getItem(LS.TASK_VIEW_CUSTOMIZER_BY_CONTEXT) || '{}',
        );
        expect(stored['TAG:TODAY'].collapsedGroupIds).toContain('group2');
        done();
      }, 50);
    });
  });
});
