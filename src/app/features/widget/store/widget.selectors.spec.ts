import {
  buildLocalCurrentTask,
  getWidgetValidUntil,
  resolveRemoteCurrentTask,
  selectWidgetData,
  selectWidgetTaskEntities,
} from './widget.selectors';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { Task } from '../../tasks/task.model';
import { Project, ProjectState } from '../../project/project.model';
import {
  PRESENCE_STALE_AFTER_MS,
  RemoteSessionView,
} from '../../tracking-presence/tracking-presence.model';
import { getDeviceLabel } from '../../tracking-presence/get-device-label.util';
import { selectLaterTodayStructure } from '../../tasks/store/task.selectors';
import { Section } from '../../section/section.model';
import { TODAY_TAG } from '../../tag/tag.const';
import { WorkContextType } from '../../work-context/work-context.model';
import { INBOX_PROJECT } from '../../project/project.const';
import { Tag } from '../../tag/tag.model';
import { createStateWithExistingTasks } from '../../../root-store/meta/task-shared-meta-reducers/test-utils';
import { appStateFeatureKey } from '../../../root-store/app-state/app-state.reducer';
import { TASK_FEATURE_NAME } from '../../tasks/store/task.reducer';
import {
  initialSectionState,
  SECTION_FEATURE_NAME,
} from '../../section/store/section.reducer';
import { initialTaskRepeatCfgState } from '../../task-repeat-cfg/store/task-repeat-cfg.reducer';
import { TASK_REPEAT_CFG_FEATURE_NAME } from '../../task-repeat-cfg/store/task-repeat-cfg.selectors';
import {
  menuTreeFeatureKey,
  menuTreeInitialState,
} from '../../menu-tree/store/menu-tree.reducer';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../task-repeat-cfg/task-repeat-cfg.model';

// Due every day since the 1st, last created on Friday 2026-07-17 (the specs' today).
const repeatCfg = (id: string, partial: Partial<TaskRepeatCfg> = {}): TaskRepeatCfg => ({
  ...DEFAULT_TASK_REPEAT_CFG,
  id,
  title: `Repeat ${id}`,
  repeatCycle: 'DAILY',
  startDate: '2026-07-01',
  lastTaskCreationDay: '2026-07-17',
  ...partial,
});

describe('getWidgetValidUntil', () => {
  const HOUR = 60 * 60 * 1000;
  const FOUR_HOURS = 4 * HOUR;

  it('should return local midnight after the given day', () => {
    // built the same way the impl does, so the expectation holds in every TZ the
    // suite runs under rather than pinning one zone's epoch
    expect(getWidgetValidUntil('2026-07-17', 0)).toBe(new Date(2026, 6, 18).getTime());
  });

  it('should push the boundary out by the start-of-next-day offset', () => {
    // 4am start-of-next-day: the 17th's snapshot stays valid until 04:00 on the 18th
    expect(getWidgetValidUntil('2026-07-17', FOUR_HOURS)).toBe(
      new Date(2026, 6, 18).getTime() + FOUR_HOURS,
    );
  });

  it('should roll over month and year boundaries', () => {
    expect(getWidgetValidUntil('2026-07-31', 0)).toBe(new Date(2026, 7, 1).getTime());
    expect(getWidgetValidUntil('2026-12-31', 0)).toBe(new Date(2027, 0, 1).getTime());
    expect(getWidgetValidUntil('2028-02-28', 0)).toBe(new Date(2028, 1, 29).getTime());
  });

  // Both transitions for each TZ the suite runs under (Berlin, then Los_Angeles), so
  // neither variant passes these vacuously.
  const DST_DAYS = ['2026-03-29', '2026-10-25', '2026-03-08', '2026-11-01'];

  // THE property, and the reason native needs no calendar rules of its own: validUntil
  // is exactly the instant the app's own logical day rolls over. Asserted against the
  // REAL getDbDateStr — a copy would keep passing if the app's day rule ever changed,
  // which is precisely the drift this test exists to catch.
  //
  // Deliberately not asserting "validUntil is local midnight": that is true in Berlin
  // and Los_Angeles but false for correct code in zones where midnight does not exist
  // (America/Santiago resolves it to 01:00). The rollover property holds everywhere.
  it('should mark exactly the instant the logical day changes', () => {
    const logicalToday = (nowMs: number, offset: number): string =>
      getDbDateStr(new Date(nowMs - offset));

    for (const dayStr of ['2026-07-17', '2026-03-28', ...DST_DAYS]) {
      for (const offset of [0, FOUR_HOURS]) {
        const validUntil = getWidgetValidUntil(dayStr, offset);
        expect(logicalToday(validUntil - 1, offset)).toBe(dayStr);
        expect(logicalToday(validUntil, offset)).not.toBe(dayStr);
      }
    }
  });
});

describe('selectWidgetData', () => {
  const DAY = '2026-07-17';
  const VALID_UNTIL = new Date(2026, 6, 18).getTime();
  const task = (id: string, partial: Partial<Task> = {}): Task =>
    ({
      id,
      title: `Task ${id}`,
      isDone: false,
      projectId: undefined,
      ...partial,
    }) as Task;

  const project = (
    id: string,
    primary?: string,
    taskIds: string[] = [],
    backlogTaskIds: string[] = [],
  ): Project =>
    ({
      id,
      title: `Project ${id}`,
      theme: primary ? { primary } : {},
      taskIds,
      backlogTaskIds,
    }) as Project;

  const projectState = (projects: Project[]): ProjectState => ({
    ids: projects.map((p) => p.id),
    entities: Object.fromEntries(projects.map((p) => [p.id, p])),
  });

  it('skips counter-only ticks but refreshes an off-list remote task title', () => {
    const tracked = task('tracked', { dueDay: '2026-07-14' });
    const remote = task('remote');
    const initial = selectWidgetTaskEntities.projector([tracked, remote], {
      tracked,
      remote,
    });
    const tick = { ...tracked, timeSpent: 1000, timeSpentOnDay: { [DAY]: 1000 } };
    expect(
      selectWidgetTaskEntities.projector([tick, remote], { tracked: tick, remote }),
    ).toBe(initial);

    const renamed = { ...remote, title: 'Updated' };
    const next = selectWidgetTaskEntities.projector([tick, renamed], {
      tracked: tick,
      remote: renamed,
    });
    expect(next['remote']?.title).toBe('Updated');
  });

  it('keeps the same blob on a tracking tick, through every input selector', () => {
    const base = createStateWithExistingTasks(['tracked', 'other']);
    const state = {
      ...base,
      [SECTION_FEATURE_NAME]: initialSectionState,
      [TASK_REPEAT_CFG_FEATURE_NAME]: initialTaskRepeatCfgState,
      [menuTreeFeatureKey]: menuTreeInitialState,
    };
    const today = state[appStateFeatureKey].todayStr;
    const withTracked = (changes: Partial<Task>): typeof state => {
      const tasks = state[TASK_FEATURE_NAME];
      const tracked = { ...(tasks.entities['tracked'] as Task), dueDay: today };
      return {
        ...state,
        [TASK_FEATURE_NAME]: {
          ...tasks,
          entities: { ...tasks.entities, tracked: { ...tracked, ...changes } },
        },
      };
    };

    const initial = selectWidgetData(withTracked({}));
    expect(initial.tasks.map((t) => t.id)).toEqual(['tracked']);
    expect(
      selectWidgetData(
        withTracked({ timeSpent: 1000, timeSpentOnDay: { [today]: 1000 } }),
      ),
    ).toBe(initial);
    expect(selectWidgetData(withTracked({ title: 'Renamed' }))).not.toBe(initial);
  });

  it('refreshes Later Today when a start time passes during tracking', () => {
    const clock = spyOn(Date, 'now').and.returnValue(1000);
    const appointment = task('appointment', { dueWithTime: 1500 });
    const tracked = task('tracked');
    const initial = selectWidgetTaskEntities.projector([tracked, appointment], {
      tracked,
      appointment,
    });
    clock.and.returnValue(2000);
    const tick = { ...tracked, timeSpent: 1000 };
    expect(
      selectWidgetTaskEntities.projector([tick, appointment], {
        tracked: tick,
        appointment,
      }),
    ).not.toBe(initial);
  });

  it('should project today tasks in order with project colors', () => {
    const result = selectWidgetData.projector(
      ['t1', 't2'],
      {
        t1: task('t1', { title: 'Task one', projectId: 'p1' }),
        t2: task('t2', { title: 'Task two', isDone: true }),
      },
      projectState([project('p1', '#ff0000')]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [],
      [],
      [],
    );
    expect(result).toEqual({
      v: 1,
      dayStr: DAY,
      validUntil: VALID_UNTIL,
      tasks: [
        { id: 't1', title: 'Task one', isDone: false, projectId: 'p1' },
        { id: 't2', title: 'Task two', isDone: true },
      ],
      projectColors: { p1: '#ff0000' },
      currentTask: null,
      projects: [],
      nextDays: [],
      tags: [],
      overdue: [],
    });
  });

  it('should skip today ids without a task entity', () => {
    const result = selectWidgetData.projector(
      ['missing', 't1'],
      { t1: task('t1') },
      projectState([]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [],
      [],
      [],
    );
    expect(result.tasks.length).toBe(1);
    expect(result.tasks[0].id).toBe('t1');
  });

  it('should omit projectId key entirely for project-less tasks (JSON null breaks the Kotlin parser contract)', () => {
    const result = selectWidgetData.projector(
      ['t1'],
      { t1: task('t1', { projectId: undefined }) },
      projectState([]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [],
      [],
      [],
    );
    expect('projectId' in result.tasks[0]).toBe(false);
  });

  it('should not include colors for projects without a theme primary', () => {
    const result = selectWidgetData.projector(
      ['t1'],
      { t1: task('t1', { projectId: 'p1' }) },
      projectState([project('p1')]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [],
      [],
      [],
    );
    expect(result.projectColors).toEqual({});
    expect(result.tasks[0].projectId).toBe('p1');
  });

  // Native judges staleness purely by `now >= validUntil`, so the boundary — not the
  // raw offset — is what has to cross the wire. dayStr rides along for the label only.
  it('should stamp the boundary including a custom start-of-next-day', () => {
    const fourAmOffset = 4 * 60 * 60 * 1000;
    const result = selectWidgetData.projector(
      ['t1'],
      { t1: task('t1') },
      projectState([]),
      [],
      '2026-07-16',
      fourAmOffset,
      null,
      [],
      new Map(),
      [],
      [],
      [],
    );
    expect(result.dayStr).toBe('2026-07-16');
    expect(result.validUntil).toBe(new Date(2026, 6, 17).getTime() + fourAmOffset);
  });

  it('should include the local device currentTask when a task is being tracked', () => {
    const result = selectWidgetData.projector(
      ['t1'],
      { t1: task('t1', { title: 'Task one', projectId: 'p1' }) },
      projectState([project('p1', '#ff0000')]),
      [],
      DAY,
      0,
      't1',
      [],
      new Map(),
      [],
      [],
      [],
    );
    expect(result.currentTask).toEqual({
      id: 't1',
      title: 'Task one',
      projectId: 'p1',
      deviceLabel: getDeviceLabel(),
      isLocal: true,
    });
  });

  it('should serialize to the exact v:1 blob shape consumed by WidgetData.kt and WidgetData.swift (see WidgetDataTest.kt / WidgetDataTests.swift)', () => {
    const result = selectWidgetData.projector(
      ['t1', 't2', 't3'],
      {
        t1: task('t1', { title: 'Task one', projectId: 'p1' }),
        t2: task('t2', { title: 'Task two', isDone: true }),
        t3: task('t3', { title: 'Task three' }),
      },
      projectState([project('p1', '#ff0000')]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [
        {
          dayStr: '2026-07-18',
          taskIds: ['t2'],
          repeatCfgs: [repeatCfg('r1', { title: 'Daily review' })],
        },
      ],
      [{ id: 'tg1', title: 'Errands', taskIds: ['t3'] } as Tag],
      [task('t4', { title: 'Task four', dueDay: '2026-07-16' })],
    );
    expect(JSON.stringify(result)).toBe(
      `{"v":1,"dayStr":"${DAY}","validUntil":${VALID_UNTIL},"tasks":[` +
        '{"id":"t1","title":"Task one","isDone":false,"projectId":"p1"},' +
        '{"id":"t3","title":"Task three","isDone":false},' +
        '{"id":"t2","title":"Task two","isDone":true}],' +
        '"projectColors":{"p1":"#ff0000"},"currentTask":null,"projects":[],' +
        `"nextDays":[{"dayStr":"2026-07-18","validUntil":${new Date(2026, 6, 19).getTime()},` +
        '"tasks":[{"id":"rpt_r1_2026-07-18","title":"Daily review","isDone":false,"isPending":true},' +
        '{"id":"t2","title":"Task two","isDone":true}]}],' +
        '"tags":[{"id":"tg1","title":"Errands","tasks":[{"id":"t3","title":"Task three","isDone":false}]}],' +
        '"overdue":[{"id":"t4","title":"Task four","isDone":false}]}',
    );
  });

  // #11944: the days after today, so the widget can move on without the app running
  it('should give each next day its own boundary, its tasks and its recurring tasks', () => {
    const result = selectWidgetData.projector(
      [],
      { t3: task('t3') },
      projectState([project('p1', '#ff0000')]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [
        {
          dayStr: '2026-07-18',
          // 'gone' was deleted after the plan was computed
          taskIds: ['t3', 'gone'],
          repeatCfgs: [repeatCfg('r1', { title: 'Daily review', projectId: 'p1' })],
        },
        { dayStr: '2026-07-19', taskIds: [], repeatCfgs: [] },
      ],
      [],
      [],
    );
    expect(result.nextDays).toEqual([
      {
        dayStr: '2026-07-18',
        validUntil: new Date(2026, 6, 19).getTime(),
        tasks: [
          { id: 't3', title: 'Task t3', isDone: false },
          {
            id: 'rpt_r1_2026-07-18',
            title: 'Daily review',
            isDone: false,
            isPending: true,
            projectId: 'p1',
          },
        ],
      },
      { dayStr: '2026-07-19', validUntil: new Date(2026, 6, 20).getTime(), tasks: [] },
    ]);
    expect(result.projectColors).toEqual({ p1: '#ff0000' });
  });

  // The planner's rule (#8220): a task of the recurring config is already due that
  // day, so listing the config as well would show the same task twice. Its
  // lastTaskCreationDay can lag behind the task (#7923).
  it('should not list a recurring task again when its task for that day exists', () => {
    const result = selectWidgetData.projector(
      [],
      { t3: task('t3', { repeatCfgId: 'r1' }) },
      projectState([]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [
        {
          dayStr: '2026-07-18',
          taskIds: ['t3'],
          repeatCfgs: [
            repeatCfg('r1', { title: 'Daily review' }),
            repeatCfg('r2', { title: 'Water plants' }),
          ],
        },
      ],
      [],
      [],
    );
    expect(result.nextDays[0].tasks.map((t) => t.id)).toEqual([
      't3',
      'rpt_r2_2026-07-18',
    ]);
  });

  // The native list renders 20 rows (MAX_TASKS); more would only grow every push.
  it('should keep a next day to the rows the widget can show', () => {
    const ids = Array.from({ length: 25 }, (_, i) => `t${i}`);
    const result = selectWidgetData.projector(
      [],
      Object.fromEntries(ids.map((id) => [id, task(id)])),
      projectState([]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [{ dayStr: '2026-07-18', taskIds: ids, repeatCfgs: [repeatCfg('r1', {})] }],
      [],
      [],
    );
    expect(result.nextDays[0].tasks.length).toBe(20);
    expect(result.nextDays[0].tasks[19].id).toBe('t19');
  });

  it('should keep open and recurring tasks ahead of completed tasks when a next day is full', () => {
    const doneIds = Array.from({ length: 20 }, (_, i) => `done${i}`);
    const result = selectWidgetData.projector(
      [],
      {
        ...Object.fromEntries(
          doneIds.map((id, i) => [id, task(id, { isDone: true, doneOn: i })]),
        ),
        open: task('open'),
      },
      projectState([]),
      [],
      DAY,
      0,
      null,
      [],
      new Map(),
      [
        {
          dayStr: '2026-07-18',
          taskIds: [...doneIds, 'open'],
          repeatCfgs: [repeatCfg('r1', {})],
        },
      ],
      [],
      [],
    );
    expect(result.nextDays[0].tasks.map((t) => t.id)).toEqual([
      'open',
      'rpt_r1_2026-07-18',
      ...doneIds.reverse().slice(0, 18),
    ]);
  });

  // #9518: a widget instance can show one project instead of Today.
  describe('projects (#9518)', () => {
    const projectsFor = (
      projects: Project[],
      tasks: Task[],
    ): ReturnType<typeof selectWidgetData.projector>['projects'] =>
      selectWidgetData.projector(
        [],
        Object.fromEntries(tasks.map((t) => [t.id, t])),
        projectState(projects),
        projects,
        DAY,
        0,
        null,
        [],
        new Map(),
        [],
        [],
        [],
      ).projects;

    it('exports Inbox independently of Today and before ordinary projects', () => {
      const inbox = { ...INBOX_PROJECT, taskIds: ['inboxTask'] };
      const work = project('work', undefined, ['todayTask']);
      const result = selectWidgetData.projector(
        ['todayTask'],
        {
          inboxTask: task('inboxTask', { projectId: inbox.id }),
          todayTask: task('todayTask', { projectId: work.id }),
        },
        projectState([inbox, work]),
        [work],
        DAY,
        0,
        null,
        [],
        new Map(),
        [],
        [],
        [],
      );

      expect(result.tasks.map((entry) => entry.id)).toEqual(['todayTask']);
      expect(result.projects.map((entry) => entry.id)).toEqual([inbox.id, work.id]);
      expect(result.projects[0].tasks.map((entry) => entry.id)).toEqual(['inboxTask']);
    });

    it('should list each selectable project with its open tasks in stored order', () => {
      const work = project('work', '#ff0000', ['t2', 'missing', 't1']);
      expect(
        projectsFor(
          [work],
          [
            task('t1', { title: 'First', projectId: 'work' }),
            task('t2', { title: 'Second', projectId: 'work' }),
          ],
        ),
      ).toEqual([
        {
          id: 'work',
          title: 'Project work',
          tasks: [
            { id: 't2', title: 'Second', isDone: false, projectId: 'work' },
            { id: 't1', title: 'First', isDone: false, projectId: 'work' },
          ],
        },
      ]);
    });

    // Native lists a done project task only for five seconds after a checkbox tap
    // on the widget (WidgetData.PROJECT_DONE_TASK_GRACE_MS). A task just tapped is
    // among the most recently done, so a few of those keep its row through the
    // push that applies the tap; the rest would only be filtered out natively.
    it('should keep the 5 most recently done tasks in their stored place', () => {
      const doneOn: { [id: string]: number | undefined } = {
        d1: undefined,
        d2: 70,
        d3: 30,
        d4: 40,
        d5: 50,
        d6: 60,
        d7: 20,
      };
      const ids = ['d1', 'o1', 'd2', 'd3', 'd4', 'd5', 'd6', 'o2', 'd7'];
      const work = project('work', undefined, ids);
      const result = projectsFor(
        [work],
        ids.map((id) =>
          task(id, { projectId: 'work', isDone: id.startsWith('d'), doneOn: doneOn[id] }),
        ),
      );
      // d1 (no doneOn, ranked oldest) and d7 (20) are the two oldest.
      expect(result[0].tasks.map((t) => [t.id, t.isDone])).toEqual([
        ['o1', false],
        ['d2', true],
        ['d3', true],
        ['d4', true],
        ['d5', true],
        ['d6', true],
        ['o2', false],
      ]);
    });

    // Done tasks stay in project.taskIds until archived, so a rarely visited
    // project can lead with many of them; they must not use up the open rows.
    it('should keep 20 open tasks past 20 leading done ones', () => {
      const taskIds = Array.from({ length: 45 }, (_, i) => `t${i + 1}`);
      const large = project('large', undefined, taskIds);
      const result = projectsFor(
        [large],
        taskIds.map((id, i) => task(id, { projectId: 'large', isDone: i < 20 })),
      );
      const listed = result[0].tasks;
      expect(listed.filter((t) => !t.isDone).map((t) => t.id)).toEqual(
        Array.from({ length: 20 }, (_, i) => `t${i + 21}`),
      );
      expect(listed.filter((t) => t.isDone).length).toBe(5);
    });

    it('should append backlog tasks after regular project tasks', () => {
      const work = project('work', undefined, ['t1'], ['t2']);
      const result = projectsFor(
        [work],
        [task('t1', { projectId: 'work' }), task('t2', { projectId: 'work' })],
      );
      expect(result[0].tasks.map((t) => t.id)).toEqual(['t1', 't2']);
    });

    it('should add the colors of project tasks to projectColors', () => {
      const work = project('work', '#00ff00', ['t1']);
      const result = selectWidgetData.projector(
        [],
        { t1: task('t1', { projectId: 'work' }) },
        projectState([work]),
        [work],
        DAY,
        0,
        null,
        [],
        new Map(),
        [],
        [],
        [],
      );
      expect(result.projectColors).toEqual({ work: '#00ff00' });
    });
  });

  describe('tags (#10348)', () => {
    const tagsFor = (
      tags: Tag[],
      tasks: Task[],
    ): ReturnType<typeof selectWidgetData.projector>['tags'] =>
      selectWidgetData.projector(
        [],
        Object.fromEntries(tasks.map((t) => [t.id, t])),
        projectState([project('work', '#00ff00')]),
        [],
        DAY,
        0,
        null,
        [],
        new Map(),
        [],
        tags,
        [],
      ).tags;
    const tag = (id: string, taskIds: string[]): Tag =>
      ({ id, title: `Tag ${id}`, taskIds }) as Tag;

    it('should list each tag with its open tasks in stored order, skipping missing ids', () => {
      expect(
        tagsFor(
          [tag('a', ['t2', 'missing', 't1']), tag('b', [])],
          [task('t1', { projectId: 'work' }), task('t2')],
        ),
      ).toEqual([
        {
          id: 'a',
          title: 'Tag a',
          tasks: [
            { id: 't2', title: 'Task t2', isDone: false },
            { id: 't1', title: 'Task t1', isDone: false, projectId: 'work' },
          ],
        },
        { id: 'b', title: 'Tag b', tasks: [] },
      ]);
    });

    it('should keep only the 5 most recently done tasks of a tag', () => {
      const done = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6'].map((id, i) =>
        task(id, { isDone: true, doneOn: (i + 1) * 10 }),
      );
      const ids = tagsFor(
        [tag('a', ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'open'])],
        [...done, task('open')],
      )[0].tasks.map((entry) => entry.id);
      // d1 has the oldest doneOn
      expect(ids).toEqual(['d2', 'd3', 'd4', 'd5', 'd6', 'open']);
    });

    it('should add the colors of tagged tasks to projectColors', () => {
      const result = selectWidgetData.projector(
        [],
        { t1: task('t1', { projectId: 'work' }) },
        projectState([project('work', '#00ff00')]),
        [],
        DAY,
        0,
        null,
        [],
        new Map(),
        [],
        [tag('a', ['t1'])],
        [],
      );
      expect(result.projectColors).toEqual({ work: '#00ff00' });
    });
  });

  describe('overdue (#12368)', () => {
    const overdueFor = (
      overdueTasks: Task[],
    ): ReturnType<typeof selectWidgetData.projector>['overdue'] =>
      selectWidgetData.projector(
        [],
        {},
        projectState([]),
        [],
        DAY,
        0,
        null,
        [],
        new Map(),
        [],
        [],
        overdueTasks,
      ).overdue;

    it('should list overdue tasks oldest first, a timed one by its time', () => {
      expect(
        overdueFor([
          task('day15', { dueDay: '2026-07-15' }),
          task('timed16', { dueWithTime: new Date(2026, 6, 16, 9, 30).getTime() }),
          task('day10', { dueDay: '2026-07-10' }),
          task('day16', { dueDay: '2026-07-16' }),
        ]).map((entry) => entry.id),
      ).toEqual(['day10', 'day15', 'day16', 'timed16']);
    });

    it('should list a calendar-invalid dueDay first without breaking the order', () => {
      expect(
        overdueFor([
          task('day15', { dueDay: '2026-07-15' }),
          task('invalid', { dueDay: '2024-02-30' }),
          task('day10', { dueDay: '2026-07-10' }),
        ]).map((entry) => entry.id),
      ).toEqual(['invalid', 'day10', 'day15']);
    });

    it('should keep only the 5 most recently done overdue tasks', () => {
      const ids = overdueFor([
        task('open', { dueDay: '2026-07-01' }),
        ...[1, 2, 3, 4, 5, 6].map((n) =>
          task(`d${n}`, { dueDay: `2026-07-0${n + 1}`, isDone: true, doneOn: n * 10 }),
        ),
      ]).map((entry) => entry.id);
      expect(ids).toEqual(['open', 'd2', 'd3', 'd4', 'd5', 'd6']);
    });
  });

  // #11109: the widget must list today's tasks in the order the Today screen shows
  // them — main list, then the "Later Today" panel (by start time), then done —
  // not in the raw stored order.
  describe('order (#11109)', () => {
    const at = (hours: number): number => new Date(2026, 6, 17, hours).getTime();

    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2026, 6, 17, 9));
    });
    afterEach(() => jasmine.clock().uninstall());

    // The Later Today panel's real source, so the widget is checked against the
    // order the screen actually renders, not against a hand-written stub.
    const laterTodayStructureFor = (
      tasks: Task[],
      currentTaskId: string | null,
    ): ReturnType<typeof selectLaterTodayStructure.projector> => {
      const snapshot = tasks.map((t) => ({
        id: t.id,
        isDone: t.isDone,
        dueDay: t.dueDay ?? null,
        dueWithTime: t.dueWithTime ?? null,
        deadlineDay: null,
        deadlineWithTime: null,
        parentId: t.parentId ?? null,
        nestedUnderId: t.nestedUnderId ?? null,
        subTaskIds: t.subTaskIds,
        tagIds: t.tagIds,
      }));
      return selectLaterTodayStructure.projector(
        snapshot,
        Object.fromEntries(snapshot.map((snap) => [snap.id, snap])),
        DAY,
        0,
        currentTaskId,
      );
    };

    const widgetOrder = (
      storedOrder: string[],
      tasks: Task[],
      currentTaskId: string | null = null,
      todaySections: Section[] = [],
    ): string[] =>
      selectWidgetData
        .projector(
          storedOrder,
          Object.fromEntries(tasks.map((t) => [t.id, t])),
          projectState([]),
          [],
          DAY,
          0,
          currentTaskId,
          laterTodayStructureFor(tasks, currentTaskId),
          new Map([[TODAY_TAG.id, todaySections]]),
          [],
          [],
          [],
        )
        .tasks.map((t) => t.id);

    const sched = (id: string, partial: Partial<Task>): Task =>
      task(id, { subTaskIds: [], dueDay: DAY, ...partial });

    it('should list the main list first, then upcoming tasks by start time, then done', () => {
      const tasks = [
        sched('B', { dueDay: undefined, dueWithTime: at(15) }),
        sched('A', { dueDay: undefined, dueWithTime: at(11) }),
        sched('C', {}),
        sched('D', { isDone: true, doneOn: at(8) }),
      ];
      expect(widgetOrder(['B', 'A', 'C', 'D'], tasks)).toEqual(['C', 'A', 'B', 'D']);
    });

    it('should keep an appointment that already started in its stored main-list place', () => {
      const tasks = [
        sched('B', { dueDay: undefined, dueWithTime: at(15) }),
        sched('P', { dueDay: undefined, dueWithTime: at(8) }),
        sched('C', {}),
      ];
      expect(widgetOrder(['B', 'P', 'C'], tasks)).toEqual(['P', 'C', 'B']);
    });

    it('should keep the tracked task in the main list even if it starts later', () => {
      const tasks = [
        sched('B', { dueDay: undefined, dueWithTime: at(15) }),
        sched('C', {}),
      ];
      expect(widgetOrder(['B', 'C'], tasks, 'B')).toEqual(['B', 'C']);
    });

    // The screen lists such a parent in both its main-list place and the panel;
    // the widget has one row per task and keeps the manual main-list place.
    it('should keep a parent that is upcoming only through a subtask in its main-list place', () => {
      const tasks = [
        sched('P', { subTaskIds: ['S'] }),
        sched('S', { dueDay: undefined, dueWithTime: at(14), parentId: 'P' }),
        sched('C', {}),
      ];
      expect(widgetOrder(['P', 'C'], tasks)).toEqual(['P', 'C']);
    });

    it('should keep a parent whose own start passed in its main-list place despite an upcoming subtask', () => {
      const tasks = [
        sched('P', { dueDay: undefined, dueWithTime: at(8), subTaskIds: ['S'] }),
        sched('S', { dueDay: undefined, dueWithTime: at(14), parentId: 'P' }),
        sched('C', {}),
      ];
      expect(widgetOrder(['P', 'C'], tasks)).toEqual(['P', 'C']);
    });

    it('should list unsectioned tasks first, then each Today section in its own order', () => {
      const tasks = [
        sched('X1', {}),
        sched('N', {}),
        sched('X2', {}),
        sched('L', { dueDay: undefined, dueWithTime: at(11) }),
      ];
      const section = {
        id: 'sec',
        contextId: TODAY_TAG.id,
        contextType: WorkContextType.TAG,
        title: 'Section',
        // the section holds an upcoming task too; it stays in the later block
        taskIds: ['X2', 'L', 'X1'],
      };
      expect(widgetOrder(['X1', 'N', 'X2', 'L'], tasks, null, [section])).toEqual([
        'N',
        'X2',
        'X1',
        'L',
      ]);
    });

    it('should move an upcoming subtask whose parent is not in Today to the later block', () => {
      const tasks = [
        sched('X', { dueDay: '2026-07-20', subTaskIds: ['S'] }),
        sched('S', { dueDay: undefined, dueWithTime: at(11), parentId: 'X' }),
        sched('C', {}),
      ];
      expect(widgetOrder(['S', 'C'], tasks)).toEqual(['C', 'S']);
    });

    // The panel structure is memoized with the clock of its last recompute, so it
    // can still list an appointment that has started since; the widget must
    // re-check the start against its own clock, as the work view does.
    it('should return a task the stale panel still lists to the main list once it started', () => {
      const tasks = [
        sched('B', {
          dueDay: undefined,
          dueWithTime: new Date(2026, 6, 17, 9, 30).getTime(),
        }),
        sched('C', {}),
      ];
      const staleStructure = laterTodayStructureFor(tasks, null);
      jasmine.clock().mockDate(new Date(2026, 6, 17, 10));
      const result = selectWidgetData.projector(
        ['B', 'C'],
        Object.fromEntries(tasks.map((t) => [t.id, t])),
        projectState([]),
        [],
        DAY,
        0,
        null,
        staleStructure,
        new Map(),
        [],
        [],
        [],
      );
      expect(staleStructure.map((e) => e.id)).toEqual(['B']);
      expect(result.tasks.map((t) => t.id)).toEqual(['B', 'C']);
    });

    it('should list done tasks newest-first like the Done list', () => {
      const tasks = [
        sched('D1', { isDone: true, doneOn: at(7) }),
        sched('C', {}),
        sched('D2', { isDone: true, doneOn: at(8) }),
      ];
      expect(widgetOrder(['D1', 'C', 'D2'], tasks)).toEqual(['C', 'D2', 'D1']);
    });
  });
});

describe('buildLocalCurrentTask', () => {
  const task = (id: string, partial: Partial<Task> = {}): Task =>
    ({
      id,
      title: `Task ${id}`,
      isDone: false,
      projectId: undefined,
      ...partial,
    }) as Task;

  it('should return null when nothing is tracked locally', () => {
    expect(buildLocalCurrentTask(null, {})).toBeNull();
  });

  it('should return null when the tracked id has no matching task entity', () => {
    expect(buildLocalCurrentTask('missing', {})).toBeNull();
  });

  it('should build the current task with the device label and isLocal true', () => {
    const result = buildLocalCurrentTask('t1', { t1: task('t1', { title: 'Write' }) });
    expect(result).toEqual({
      id: 't1',
      title: 'Write',
      deviceLabel: getDeviceLabel(),
      isLocal: true,
    });
  });

  it('should include projectId only when set', () => {
    const result = buildLocalCurrentTask('t1', {
      t1: task('t1', { projectId: 'p1' }),
    });
    expect(result?.projectId).toBe('p1');
  });
});

describe('resolveRemoteCurrentTask', () => {
  const task = (id: string, partial: Partial<Task> = {}): Task =>
    ({
      id,
      title: `Task ${id}`,
      isDone: false,
      projectId: undefined,
      ...partial,
    }) as Task;

  const view = (partial: {
    isStale?: boolean;
    state?: 'tracking' | 'stopped';
    taskId?: string | null;
    deviceLabel?: string;
  }): RemoteSessionView =>
    ({
      isStale: partial.isStale ?? false,
      session: {
        receivedAt: 1_000,
        payload: {
          state: partial.state ?? 'tracking',
          taskId: partial.taskId ?? 't1',
          deviceLabel: partial.deviceLabel ?? 'Desktop',
        },
      },
    }) as RemoteSessionView;

  it('should return null when there is no remote session', () => {
    expect(resolveRemoteCurrentTask(null, {})).toBeNull();
  });

  it('should return null when the remote session is stale', () => {
    expect(
      resolveRemoteCurrentTask(view({ isStale: true }), { t1: task('t1') }),
    ).toBeNull();
  });

  it('should return null when the remote device is not actively tracking', () => {
    expect(
      resolveRemoteCurrentTask(view({ state: 'stopped' }), { t1: task('t1') }),
    ).toBeNull();
  });

  it('should return null when the remote task is not known locally', () => {
    expect(resolveRemoteCurrentTask(view({}), {})).toBeNull();
  });

  it('should resolve the remote task with its device label and isLocal false', () => {
    const result = resolveRemoteCurrentTask(view({ deviceLabel: 'Desktop' }), {
      t1: task('t1', { title: 'Write report' }),
    });
    expect(result).toEqual({
      id: 't1',
      title: 'Write report',
      deviceLabel: 'Desktop',
      isLocal: false,
      expiresAt: 1_000 + PRESENCE_STALE_AFTER_MS,
    });
  });
});
