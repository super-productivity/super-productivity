import { DEFAULT_GLOBAL_CONFIG } from '../../features/config/default-global-config.const';
import { MenuTreeKind } from '../../features/menu-tree/store/menu-tree.model';
import { Task } from '../../features/tasks/task.model';
import { sumSubTaskTimeLeft } from '../../features/tasks/util/sum-sub-task-time-left';
import { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { DEFECT } from './defect';
import { DEVICE_SETTINGS, RowType } from './field-rules';
import {
  Adapter,
  Cells,
  dayOf,
  decode,
  Entity,
  INBOX,
  nameOf,
  TODAY,
  TreeNode,
  TREES,
  TTMap,
  typeOf,
} from './flatten';
import {
  comparePos,
  hasContentAfter,
  isArchived,
  isDeleted,
  Pos,
  read,
  Row,
  Stamp,
} from './kernel';

// ------------------------------------------------------------- the rows as state

/** The app state that the rows mean. Pure: nothing is repaired or written back. */
export const project = (
  rows: ReadonlyMap<string, Row>,
  base: AppStateSnapshot,
  todayStr: string,
  /** How long after midnight this person's day starts. */
  startOfNextDayDiffMs = 0,
): AppStateSnapshot => {
  const b = base as unknown as Record<string, Record<string, unknown>>;
  const live: Partial<Record<RowType, Map<string, Row>>> = {};
  /** When something was named by the mark on the deleted thing it was in. */
  const nameIn = (row: Row, name: string): Stamp | undefined => {
    const [stamp, isNamed] = row[name] ?? [];
    // An earlier version kept the names in the mark, so the newer mark replaced the older.
    if (!isNamed || (DEFECT.is === 'oneMark' && stamp !== row['deleted'][0]))
      return undefined;
    return stamp;
  };
  /**
   * A deleted task or project names what went with it. What has left it since, what was
   * changed later and what the deleting device had not seen stays.
   */
  const goesWith = (id: string, row: Row, home: string): boolean => {
    const at = rows.get(home);
    if (!at || !isDeleted(at)) return false;
    // Archived tasks go with their project without being named.
    const since =
      home.startsWith('project:') && isArchived(row)
        ? at['deleted'][0]
        : nameIn(at, `gone/${id}`);
    return !!since && !hasContentAfter(row, since);
  };
  const isGoneTask = (id: string, row: Row): boolean => {
    const parentId = read(row, 'parentId');
    const parent = parentId ? rows.get(`task:${parentId}`) : undefined;
    if (!parent) return goesWith(id, row, `project:${read(row, 'projectId')}`);
    if (goesWith(id, row, `task:${parentId}`)) return true;
    // With its task into the deleted project's grave, unless it was changed later. This
    // looks no further up: two devices can put two tasks into each other.
    const itsProject = `project:${read(parent, 'projectId')}`;
    return (
      !isDeleted(parent) &&
      goesWith(`task:${parentId}`, parent, itsProject) &&
      goesWith(id, row, itsProject)
    );
  };
  for (const [id, row] of rows) {
    if (isDeleted(row)) continue;
    const type = typeOf(id);
    if (type === 'task' && isGoneTask(id, row)) continue;
    if (type === 'note' && goesWith(id, row, `project:${read(row, 'projectId')}`))
      continue;
    if (type === 'repeat') {
      const home = rows.get(`project:${read(row, 'projectId')}`);
      if (home && isDeleted(home) && !hasContentAfter(row, home['deleted'][0])) continue;
    }
    (live[type] ??= new Map()).set(nameOf(id), row);
  }
  const of = (type: RowType): Map<string, Row> => live[type] ?? new Map();
  const posIn = (type: RowType, id: string, cell: string): Pos | undefined =>
    read(of(type).get(id)!, cell) as Pos | undefined;
  const sorted = (ids: string[], type: RowType, cell: string): string[] =>
    ids.sort(
      (x, y) =>
        comparePos(posIn(type, x, cell), posIn(type, y, cell)) || (x < y ? -1 : 1),
    );
  const withModified = (entity: Entity, row: Row): Entity => {
    // `modified` needs no field of its own: it is the newest stamp.
    const newest = Object.values(row).reduce((m, [stamp]) => (stamp > m ? stamp : m), '');
    entity['modified'] = parseInt(newest.slice(0, 9), 36);
    return entity;
  };
  /** What a field pointed to is gone: read it as the default. */
  const homeProject = (entity: Entity): void => {
    if (entity['projectId'] && !of('project').has(entity['projectId'] as string))
      entity['projectId'] = INBOX;
  };

  // ---- tasks
  const projects = of('project');
  const tags = of('tag');
  const tasks = of('task');
  const isInArchive = (id: string): boolean => isArchived(tasks.get(id)!);
  /** The task it says it is in, if both are in the list or were archived together. */
  const statedParent = (id: string): string | undefined => {
    const home = read(tasks.get(id)!, 'parentId') as string | undefined;
    if (!home || home === id || !tasks.has(home)) return undefined;
    const isHere = isInArchive(id)
      ? isInArchive(home) && read(tasks.get(id)!, 'archived') === home
      : !isInArchive(home);
    return isHere || DEFECT.is === 'ownFlag' ? home : undefined;
  };
  /**
   * That one must not be in another itself. This looks one step up and no further, so in
   * a circle or a chain that several devices made, all of them are main tasks.
   */
  const parentOf = (id: string): string | undefined => {
    const home = statedParent(id);
    return home && !statedParent(home) ? home : undefined;
  };
  const entities = new Map<string, Entity>();
  const children = new Map<string, string[]>();
  for (const [id, row] of tasks) {
    const entity = withModified(decode('task', id, row), row);
    entity['subTaskIds'] = [];
    // What was deleted before this account began has no mark. An archived task still says so,
    // as in the backup that it came with.
    const isBeforeOurTime = (type: RowType, target: unknown): boolean =>
      !!target && isArchived(row) && !rows.has(`${type}:${target}`);
    entity['tagIds'] = (entity['tagIds'] as string[]).filter(
      (tag) => tags.has(tag) || isBeforeOurTime('tag', tag),
    );
    entity['timeEstimate'] ??= 0;
    const day = read(row, 'day') as string | undefined;
    if (DEFECT.is === 'oneDue') Object.assign(entity, day);
    else {
      // A time only counts while the task is planned for its day.
      const at = read(row, 'at') as [number, string] | undefined;
      const time = at && at[1] === day ? at[0] : undefined;
      if (time) entity['dueWithTime'] = time;
      else if (day) entity['dueDay'] = day;
      const remindAt = read(row, `remind/${time ?? day}`);
      if (remindAt) entity['remindAt'] = remindAt;
    }
    // Read rules: no such project means the inbox, no such parent means top level. A
    // subtask without its task stays in the project where that was.
    const lost = !entity['projectId'] && rows.get(`task:${entity['parentId']}`);
    if (lost) entity['projectId'] = read(lost, 'projectId');
    if (
      !projects.has(entity['projectId'] as string) &&
      !isBeforeOurTime('project', entity['projectId'])
    )
      entity['projectId'] = INBOX;
    if (
      entity['repeatCfgId'] &&
      !of('repeat').has(entity['repeatCfgId'] as string) &&
      !isBeforeOurTime('repeat', entity['repeatCfgId'])
    )
      delete entity['repeatCfgId'];
    if (
      entity['issueProviderId'] &&
      !of('provider').has(entity['issueProviderId'] as string) &&
      !isBeforeOurTime('provider', entity['issueProviderId'])
    )
      for (const field in entity) if (field.startsWith('issue')) delete entity[field];
    const parentId = parentOf(id);
    if (parentId) children.set(parentId, [...(children.get(parentId) ?? []), id]);
    else delete entity['parentId'];
    // An archived task reads the way the app writes it on archiving (mapTasksToArchiveFormat),
    // also when another device reopened or planned it without knowing. Nothing is written back.
    if (isArchived(row) && DEFECT.is !== 'rawArchive') {
      for (const name of ['dueDay', 'dueWithTime', 'remindAt', 'reminderId'])
        delete entity[name];
      // One that was done already may have no date: old versions did not note it.
      if (read(row, 'archived') === true && !entity['isDone']) {
        entity['isDone'] = true;
        entity['doneOn'] = parseInt(row['archived'][0].slice(0, 9), 36);
      }
    }
    entities.set(id, entity);
  }
  type Days = Record<string, number>;
  const add = (to: Entity, days: Days): void => {
    const sum = { ...(to['timeSpentOnDay'] as Days) };
    for (const day in days) sum[day] = (sum[day] ?? 0) + days[day];
    to['timeSpentOnDay'] = sum;
  };
  /**
   * If a task is put under one with time of its own, the app drops that time. It's noted as a
   * minus on the subtask, which shows the parent's time. Apart from each other, as when the
   * parent was archived elsewhere, the minus says nothing.
   */
  const dropMinus = (entity: Entity): void => {
    const days = Object.entries(entity['timeSpentOnDay'] as Days);
    if (days.some(([, ms]) => ms < 0))
      entity['timeSpentOnDay'] = Object.fromEntries(days.filter(([, ms]) => ms >= 0));
  };
  for (const entity of entities.values()) if (!entity['parentId']) dropMinus(entity);
  for (const [parentId, ids] of children) {
    const parent = entities.get(parentId)!;
    parent['subTaskIds'] = sorted(ids, 'task', 'pos/parent');
    const own = parent['timeSpentOnDay'] as Days;
    if (DEFECT.is !== 'parentTime') {
      // Tracked on the task while another device gave it its first subtask. The app moves
      // such time to that subtask, so this is where it is shown.
      parent['timeSpentOnDay'] = {};
      add(entities.get(ids[0])!, own);
    }
    for (const id of ids) {
      const child = entities.get(id)!;
      child['projectId'] = parent['projectId'];
      dropMinus(child);
      add(parent, child['timeSpentOnDay'] as Days);
    }
  }
  for (const entity of entities.values()) {
    entity['timeSpent'] = Object.values(entity['timeSpentOnDay'] as Days).reduce(
      (x, y) => x + y,
      0,
    );
  }
  for (const [parentId, ids] of DEFECT.is === 'ownEstimate' ? [] : children) {
    entities.get(parentId)!['timeEstimate'] = sumSubTaskTimeLeft(
      ids.map((id) => entities.get(id)! as unknown as Task),
    );
  }

  // ---- lists of tasks
  const active = [...entities.keys()].filter((id) => !isInArchive(id)).sort();
  const adapter = (ids: string[], from: Map<string, Entity>): Adapter => ({
    ids,
    entities: Object.fromEntries(ids.map((id) => [id, from.get(id)!])),
  });
  const isToday = (e: Entity): boolean =>
    e['dueWithTime']
      ? dayOf((e['dueWithTime'] as number) - startOfNextDayDiffMs) === todayStr
      : e['dueDay'] === todayStr;
  const top = active.filter((id) => !entities.get(id)!['parentId']);
  const inTag = (tagId: string): string[] =>
    tagId === TODAY
      ? active.filter((id) => {
          const e = entities.get(id)!;
          const parent = entities.get((e['parentId'] as string) ?? '');
          return isToday(e) && !(parent && isToday(parent));
        })
      : active.filter((id) => (entities.get(id)!['tagIds'] as string[]).includes(tagId));
  const inSection = new Map<string, string[]>();
  for (const id of active) {
    const row = tasks.get(id)!;
    for (const cell in row) {
      if (!cell.startsWith('pos/section/')) continue;
      const context = cell.slice('pos/section/'.length);
      const section = (row[cell][1] as Pos | undefined)?.[2];
      if (!section || (context !== TODAY && entities.get(id)!['projectId'] !== context))
        continue;
      inSection.set(section, [...(inSection.get(section) ?? []), id]);
    }
  }

  // ---- everything else
  /** All entries of a type, each read by the table; `extra` adds what is worked out. */
  const read1 = (
    type: RowType,
    extra: (entity: Entity, row: Row) => object = () => ({}),
  ): Map<string, Entity> =>
    new Map(
      [...of(type)].map(([id, row]) => {
        const entity = decode(type, id, row);
        return [id, { ...entity, ...extra(entity, row) }] as const;
      }),
    );
  const byPlace = (type: RowType, from: Map<string, Entity>): Adapter =>
    adapter(sorted([...from.keys()], type, 'pos/list'), from);
  const byId = (from: Map<string, Entity>): Adapter =>
    adapter([...from.keys()].sort(), from);
  const kept = (slice: string, id: string, field: string): unknown =>
    (b[slice] as unknown as Adapter | undefined)?.entities?.[id]?.[field];

  const notes = read1('note', (e, row) => {
    homeProject(e);
    return withModified(e, row);
  });
  const noteIds = [...notes.keys()].sort();
  /** The mark names its project: moved to another one, a task is on the normal list there. */
  const isBacklog = (t: string): boolean => {
    const mark = read(tasks.get(t)!, 'backlog');
    return mark === true || (!!mark && mark === entities.get(t)!['projectId']);
  };
  const projectEntities = read1('project', ({ id }) => {
    const mine = top.filter((t) => entities.get(t)!['projectId'] === id);
    return {
      taskIds: sorted(
        mine.filter((t) => !isBacklog(t)),
        'task',
        'pos/project',
      ),
      backlogTaskIds: sorted(mine.filter(isBacklog), 'task', 'pos/project'),
      noteIds: sorted(
        noteIds.filter((n) => notes.get(n)!['projectId'] === id),
        'note',
        'pos/project',
      ),
    };
  });
  const tagEntities = read1('tag', ({ id }) => ({
    taskIds: sorted(inTag(id), 'task', `pos/${id}`),
  }));
  const habits = read1('habit', ({ id }) => ({
    isOn: kept('simpleCounter', id, 'isOn') ?? false,
  }));
  const repeats = read1('repeat', (e) => {
    homeProject(e);
    return { tagIds: (e['tagIds'] as string[]).filter((tag) => tags.has(tag)) };
  });
  const sections = read1('section', (e) => ({
    taskIds: sorted(inSection.get(e.id) ?? [], 'task', `pos/section/${e['contextId']}`),
  }));
  for (const [id, e] of sections)
    if (e['contextId'] !== TODAY && !projects.has(e['contextId'] as string))
      sections.delete(id);
  const providers = read1('provider', (e) =>
    e['defaultProjectId'] && !projects.has(e['defaultProjectId'] as string)
      ? { defaultProjectId: null }
      : {},
  );

  const panels = read1('panel', (e) => ({
    taskIds: (e['taskIds'] as string[]).filter((id) => entities.has(id)),
  }));
  const boardCfgs = sorted([...of('board').keys()], 'board', 'pos/list').map((id) => ({
    ...decode('board', id, of('board').get(id)!),
    panels: sorted(
      [...panels.keys()].filter((p) => posIn('panel', p, 'pos/board')?.[2] === id),
      'panel',
      'pos/board',
    ).map((p) => panels.get(p)!),
  }));

  // A folder whose folder is gone is at the top. If two devices put two folders into each
  // other, the newer move counts and the other folder goes to the top.
  const menuTree: Record<string, TreeNode[]> = {};
  for (const [tree, type, kind] of TREES) {
    const folders = new Map(
      [...of('folder')].filter(([, r]) => read(r, 'tree') === tree),
    );
    const homeOf = (id: string): string => {
      const home = posIn('folder', id, 'pos/menu')?.[2] ?? '';
      return folders.has(home) ? home : '';
    };
    const cut = new Set<string>();
    const moved = (id: string): string => folders.get(id)!['pos/menu']?.[0] ?? '';
    for (const id of DEFECT.is === 'folderLoop' ? [] : [...folders.keys()].sort()) {
      const way: string[] = [];
      for (let at = id; at && !cut.has(at) && !way.includes(at); at = homeOf(at)) {
        way.push(at);
        if (homeOf(at) === id)
          cut.add(way.reduce((x, y) => (moved(y) < moved(x) ? y : x)));
      }
    }
    const inside = new Map<string, [RowType, string][]>();
    const place = (home: string, node: [RowType, string]): void =>
      void inside.set(home, [...(inside.get(home) ?? []), node]);
    for (const id of folders.keys()) place(cut.has(id) ? '' : homeOf(id), ['folder', id]);
    for (const id of of(type).keys()) {
      const pos = posIn(type, id, 'pos/menu');
      // Not in the tree: the menu shows it after all others.
      if (pos && (!pos[2] || folders.has(pos[2]))) place(pos[2] ?? '', [type, id]);
    }
    const nodesIn = (home: string): TreeNode[] =>
      (inside.get(home) ?? [])
        .sort(
          (x, y) =>
            comparePos(posIn(...x, 'pos/menu'), posIn(...y, 'pos/menu')) ||
            (x[1] < y[1] ? -1 : 1),
        )
        .map(([what, id]) => {
          if (what !== 'folder') return { k: kind, id };
          return {
            ...decode('folder', id, folders.get(id)!),
            k: MenuTreeKind.FOLDER,
            children: nodesIn(id),
          } as unknown as TreeNode;
        });
    menuTree[tree] = nodesIn('');
  }

  const globalConfig: Record<string, unknown> = { ...b['globalConfig'] };
  // One that not every account has, such as a note, belonged to another account.
  for (const section in globalConfig)
    if (!(section in DEFAULT_GLOBAL_CONFIG) && !of('config').has(section))
      delete globalConfig[section];
  for (const [section, row] of of('config')) {
    const settings: Record<string, unknown> = { ...decode('config', section, row) };
    delete settings['id'];
    const here = b['globalConfig']?.[section] as Cells | undefined;
    for (const key of DEVICE_SETTINGS[section] ?? [])
      if (here && key in here) settings[key] = here[key];
    globalConfig[section] = settings;
  }

  // ---- work sessions, kept where this device keeps them
  type Sessions = Record<string, TTMap>;
  const parts: Record<'archiveOld' | 'archiveYoung' | 'timeTracking', Sessions> = {
    archiveOld: { project: {}, tag: {} },
    archiveYoung: { project: {}, tag: {} },
    timeTracking: { project: {}, tag: {} },
  };
  for (const [id, row] of of('tt')) {
    const [type, ctx, day] = id.split(':');
    // Goes with its project or tag, and comes back with it.
    if (!(type === 'project' ? projects : tags).has(ctx)) continue;
    const data: Record<string, unknown> = { ...decode('tt', id, row) };
    delete data['id'];
    for (const edge of ['s', 'e']) {
      // The widest any device has seen since somebody last set it by hand.
      const since = row[edge]?.[0] ?? '';
      const seen = Object.keys(row)
        .filter((c) => c === edge || (c.startsWith(`${edge}/`) && row[c][0] > since))
        .map((c) => row[c][1] as number)
        .filter((n) => n !== undefined);
      if (seen.length)
        (data as Cells)[edge] = edge === 's' ? Math.min(...seen) : Math.max(...seen);
    }
    const isIn = (part: 'archiveOld' | 'archiveYoung' | 'timeTracking'): boolean => {
      const slice = b[part] as Record<string, unknown> | undefined;
      const sessions = (part === 'timeTracking' ? slice : slice?.['timeTracking']) as
        | Sessions
        | undefined;
      return !!sessions?.[type]?.[ctx]?.[day];
    };
    // Where this device keeps it; what it never had goes where the app would move it.
    const part =
      (['archiveOld', 'archiveYoung', 'timeTracking'] as const).find(isIn) ??
      (day < todayStr ? 'archiveYoung' : 'timeTracking');
    ((parts[part][type][ctx] ??= {})[day] as unknown) = data;
  }

  // A future day lists the tasks due then, without subtasks whose parent is on the same day.
  const days: Record<string, string[]> = {};
  for (const id of active) {
    const e = entities.get(id)!;
    const day = e['dueWithTime'] ? undefined : (e['dueDay'] as string | undefined);
    if (!day || day <= todayStr) continue;
    const parent = entities.get((e['parentId'] as string) ?? '');
    if (parent && parent['dueDay'] === day) continue;
    (days[day] ??= []).push(id);
  }
  for (const day in days) sorted(days[day], 'task', 'pos/plan');
  const old = new Set((b['archiveOld']['task'] as Adapter | undefined)?.ids);
  const isOld = (id: string): boolean =>
    old.has((entities.get(id)!['parentId'] as string) ?? id);
  const archived = [...entities.keys()].filter(isInArchive).sort();
  const archive = (slice: 'archiveYoung' | 'archiveOld'): object => ({
    ...b[slice],
    timeTracking: parts[slice],
    task: adapter(
      archived.filter((id) => isOld(id) === (slice === 'archiveOld')),
      entities,
    ),
  });
  const dismissed = [...of('dismissed')].map(
    ([id, row]) => [id, decode('dismissed', id, row)['events']] as const,
  );
  const plannerRow = of('app').get('planner');
  return {
    ...base,
    task: {
      ...b['task'],
      ...adapter(active, entities),
      ...(dismissed.length
        ? { dismissedCalendarAutoImportEventIdsByProvider: Object.fromEntries(dismissed) }
        : {}),
    },
    project: { ...b['project'], ...byPlace('project', projectEntities) },
    tag: { ...b['tag'], ...byPlace('tag', tagEntities) },
    note: {
      ...b['note'],
      ...byId(notes),
      todayOrder: sorted(
        noteIds.filter((n) => notes.get(n)!['isPinnedToToday']),
        'note',
        'pos/today',
      ),
    },
    simpleCounter: { ...b['simpleCounter'], ...byPlace('habit', habits) },
    taskRepeatCfg: { ...b['taskRepeatCfg'], ...byPlace('repeat', repeats) },
    section: { ...b['section'], ...byPlace('section', sections) },
    issueProvider: { ...b['issueProvider'], ...byPlace('provider', providers) },
    metric: { ...b['metric'], ...byId(read1('metric')) },
    boards: { ...b['boards'], boardCfgs },
    menuTree,
    globalConfig,
    pluginUserData: byId(read1('pluginData')).ids.map((id) =>
      read1('pluginData').get(id),
    ),
    pluginMetadata: byId(read1('plugin')).ids.map((id) => read1('plugin').get(id)),
    planner: {
      ...b['planner'],
      days,
      ...(plannerRow
        ? {
            addPlannedTasksDialogLastShown: read(
              plannerRow,
              'addPlannedTasksDialogLastShown',
            ),
          }
        : {}),
    },
    timeTracking: parts.timeTracking,
    archiveYoung: archive('archiveYoung'),
    archiveOld: archive('archiveOld'),
  } as unknown as AppStateSnapshot;
};
