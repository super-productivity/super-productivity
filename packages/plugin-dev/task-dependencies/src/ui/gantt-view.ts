/**
 * Read-only Gantt view: a label column of focusable task buttons (Enter opens
 * the task) next to a hand-rolled SVG day grid with bars and dependency arrows.
 */
import type { PluginAPI, Project, Task } from '@super-productivity/plugin-api';
import { buildGantt, dateFromDayIndex, GanttModel, GanttRow } from '../gantt-layout';
import { loadAllDeps } from '../store';
import { fill, h, renderIfChanged, s, Texts } from './dom';

const DAY_W = 28;
const ROW_H = 30;
const HEADER_H = 40;
const ALL_PROJECTS = '';

export interface GanttState {
  projectId: string;
  showDone: boolean;
}

const localTodayStr = (): string => {
  const d = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const rowLabel = (api: PluginAPI, row: GanttRow, texts: Texts): HTMLElement =>
  h(
    'button',
    {
      type: 'button',
      class: `row-label${row.isDone ? ' done' : ''}${row.isSubTask ? ' sub' : ''}`,
      title: texts['BLOCK.OPEN_TASK'],
      onclick: () => void api.selectTask(row.id),
    },
    h('span', { class: 'title' }, row.title),
    row.openBlockerCount
      ? h(
          'span',
          { class: 'badge' },
          fill(texts['GANTT.BLOCKED_BY_COUNT'], { count: row.openBlockerCount }),
        )
      : null,
    row.isLate
      ? h(
          'span',
          { class: 'badge late', title: texts['GANTT.LATE'] },
          texts['GANTT.LATE_BADGE'],
        )
      : null,
  );

const header = (m: GanttModel, lang: string): SVGElement[] => {
  const dayFmt = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', day: 'numeric' });
  const monthFmt = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', month: 'short' });
  const out: SVGElement[] = [];
  for (let day = m.startDay; day <= m.endDay; day++) {
    const x = (day - m.startDay) * DAY_W;
    const date = dateFromDayIndex(day);
    const weekday = date.getUTCDay();
    if (weekday === 0 || weekday === 6) {
      out.push(s('rect', { x, y: 0, width: DAY_W, height: '100%', class: 'weekend' }));
    }
    if (day === m.startDay || date.getUTCDate() === 1) {
      out.push(s('text', { x: x + 4, y: 14, class: 'month' }, monthFmt.format(date)));
    }
    out.push(s('text', { x: x + DAY_W / 2, y: 32, class: 'day' }, dayFmt.format(date)));
  }
  const todayX = (m.todayDay - m.startDay) * DAY_W + DAY_W / 2;
  out.push(
    s('line', { x1: todayX, x2: todayX, y1: HEADER_H - 4, y2: '100%', class: 'today' }),
  );
  return out;
};

const barTitle = (row: GanttRow, texts: Texts, dateFmt: Intl.DateTimeFormat): string =>
  [
    row.title,
    row.isProjected ? texts['GANTT.PROJECTED'] : '',
    row.deadlineDay === null
      ? ''
      : fill(texts['GANTT.DEADLINE'], {
          date: dateFmt.format(dateFromDayIndex(row.deadlineDay)),
        }),
    row.isLate ? texts['GANTT.LATE'] : '',
  ]
    .filter(Boolean)
    .join(' · ');

const bar = (m: GanttModel, row: GanttRow, i: number, title: string): SVGElement =>
  s(
    'rect',
    {
      x: ((row.startDay as number) - m.startDay) * DAY_W + 3,
      y: HEADER_H + i * ROW_H + 7,
      width: ((row.endDay as number) - (row.startDay as number) + 1) * DAY_W - 6,
      height: ROW_H - 14,
      rx: 4,
      class: [
        'bar',
        row.isDone && 'done',
        row.isProjected && 'projected',
        row.isLate && 'late',
      ]
        .filter(Boolean)
        .join(' '),
    },
    s('title', {}, title),
  );

/** Flag at the end of the deadline day. */
const deadlineMark = (
  m: GanttModel,
  row: GanttRow,
  i: number,
  title: string,
): SVGElement => {
  const x = ((row.deadlineDay as number) - m.startDay + 1) * DAY_W - 1;
  const y = HEADER_H + i * ROW_H;
  return s(
    'path',
    {
      d: `M${x},${y + 4} V${y + ROW_H - 4} M${x},${y + 4} h-6 l3,3 l-3,3 h6`,
      class: `deadline${row.isLate ? ' late' : ''}`,
    },
    s('title', {}, title),
  );
};

/** Elbow arrow from the blocker's end to the blocked task's start. */
const arrow = (
  m: GanttModel,
  from: number,
  to: number,
  isConflict: boolean,
): SVGElement => {
  const a = m.rows[from];
  const b = m.rows[to];
  const x1 = ((a.endDay as number) - m.startDay + 1) * DAY_W - 3;
  const x2 = ((b.startDay as number) - m.startDay) * DAY_W + 3;
  const y1 = HEADER_H + from * ROW_H + ROW_H / 2;
  const y2 = HEADER_H + to * ROW_H + ROW_H / 2;
  const midY = y2 + (y1 < y2 ? -ROW_H / 2 : ROW_H / 2);
  const d =
    x2 - x1 >= 12
      ? `M${x1},${y1} H${x1 + 6} V${y2} H${x2}`
      : `M${x1},${y1} H${x1 + 6} V${midY} H${x2 - 8} V${y2} H${x2}`;
  return s('path', {
    d,
    class: `arrow${isConflict ? ' conflict' : ''}`,
    'marker-end': `url(#${isConflict ? 'arrow-conflict' : 'arrow'})`,
  });
};

const arrowMarker = (id: string): SVGElement =>
  s(
    'marker',
    {
      id,
      viewBox: '0 0 10 10',
      refX: 9,
      refY: 5,
      markerWidth: 6,
      markerHeight: 6,
      orient: 'auto',
    },
    s('path', { d: 'M0,0 L10,5 L0,10 z' }),
  );

const chart = (m: GanttModel, lang: string, texts: Texts): SVGElement => {
  const dateFmt = new Intl.DateTimeFormat(lang, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
  });
  const index = new Map(m.rows.map((r, i) => [r.id, i]));
  return s(
    'svg',
    {
      width: (m.endDay - m.startDay + 1) * DAY_W,
      height: HEADER_H + m.rows.length * ROW_H,
      'aria-hidden': 'true',
    },
    s('defs', {}, arrowMarker('arrow'), arrowMarker('arrow-conflict')),
    ...header(m, lang),
    ...m.rows.flatMap((r, i) => {
      const title = barTitle(r, texts, dateFmt);
      const mark = r.deadlineDay === null ? [] : [deadlineMark(m, r, i, title)];
      return [bar(m, r, i, title), ...mark];
    }),
    ...m.edges.map((e) =>
      arrow(m, index.get(e.fromId) as number, index.get(e.toId) as number, e.isConflict),
    ),
  );
};

const toolbar = (
  projects: Project[],
  state: GanttState,
  texts: Texts,
  onChange: (next: GanttState) => void,
): HTMLElement => {
  const select = h(
    'select',
    {
      id: 'project',
      onchange: (e: Event) =>
        onChange({ ...state, projectId: (e.target as HTMLSelectElement).value }),
    },
    h(
      'option',
      { value: ALL_PROJECTS, selected: state.projectId === ALL_PROJECTS },
      texts['GANTT.ALL_PROJECTS'],
    ),
    ...projects.map((p) =>
      h('option', { value: p.id, selected: p.id === state.projectId }, p.title),
    ),
  );
  const done = h('input', {
    type: 'checkbox',
    id: 'show-done',
    checked: state.showDone,
    onchange: (e: Event) =>
      onChange({ ...state, showDone: (e.target as HTMLInputElement).checked }),
  });
  return h(
    'div',
    { class: 'toolbar' },
    h('label', { for: 'project' }, texts['GANTT.PROJECT']),
    select,
    h('label', {}, done, ` ${texts['GANTT.SHOW_DONE']}`),
  );
};

const unscheduledSection = (
  api: PluginAPI,
  rows: GanttRow[],
  texts: Texts,
): HTMLElement[] =>
  rows.length
    ? [
        h(
          'section',
          { class: 'unscheduled' },
          h('h3', {}, texts['GANTT.UNSCHEDULED']),
          h('p', { class: 'muted' }, texts['GANTT.UNSCHEDULED_HINT']),
          ...rows.map((r) => rowLabel(api, r, texts)),
        ),
      ]
    : [];

const visibleTasks = (tasks: Task[], state: GanttState): Task[] =>
  tasks.filter(
    (t) =>
      (state.projectId === ALL_PROJECTS || t.projectId === state.projectId) &&
      (state.showDone || !t.isDone),
  );

export const renderGantt = async (
  api: PluginAPI,
  root: HTMLElement,
  state: GanttState,
  texts: Texts,
  onStateChange: (next: GanttState) => void,
): Promise<void> => {
  const [tasks, allProjects, deps, day] = await Promise.all([
    api.getTasks(),
    api.getAllProjects(),
    loadAllDeps(api),
    api.getDayContext?.(),
  ]);
  const projects = allProjects.filter((p) => !p.isArchived);
  const m = buildGantt({
    tasks: visibleTasks(tasks, state),
    allTasks: tasks,
    deps,
    todayStr: day?.todayStr ?? localTodayStr(),
  });
  const lang = api.cfg.lang?.code ?? 'en';
  const isEmpty = !m.rows.length && !m.unscheduled.length;
  const signature = JSON.stringify({
    m,
    state,
    lang,
    projects: projects.map((p) => [p.id, p.title]),
  });
  const isFirst = !root.hasChildNodes();
  // A rebuild replaces the toolbar and timeline; keep scroll and keyboard focus.
  const prevScroll = root.querySelector('.timeline')?.scrollLeft ?? 0;
  const focusedId = root.contains(document.activeElement)
    ? document.activeElement?.id
    : '';
  const rendered = renderIfChanged(root, signature, () => [
    toolbar(projects, state, texts, onStateChange),
    isEmpty
      ? h('p', { class: 'muted' }, texts['GANTT.EMPTY'])
      : h(
          'div',
          { class: 'gantt' },
          h(
            'div',
            { class: 'labels', style: `padding-top:${HEADER_H}px` },
            ...m.rows.map((r) => rowLabel(api, r, texts)),
          ),
          h('div', { class: 'timeline' }, chart(m, lang, texts)),
        ),
    ...unscheduledSection(api, m.unscheduled, texts),
  ]);
  if (!rendered) return;
  // Open near today; old overdue or done bars can stretch the axis far back.
  const timeline = root.querySelector('.timeline');
  if (timeline) {
    timeline.scrollLeft = isFirst
      ? Math.max(0, (m.todayDay - m.startDay - 2) * DAY_W)
      : prevScroll;
  }
  if (focusedId) document.getElementById(focusedId)?.focus();
};
