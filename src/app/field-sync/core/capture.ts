/* eslint-disable @typescript-eslint/naming-convention -- '#' marks an order inside a cell */
import { DEFAULT_METRIC_FOR_DAY } from '../../features/metric/metric.const';
import { DEFECT } from './defect';
import { OPEN, RowType, SCHEMA } from './field-rules';
import { Cells, encode, Flat, nameOf, ruleOf, same, typeOf } from './flatten';
import {
  CounterBase,
  LocalStore,
  Pos,
  read,
  readCounter,
  repositions,
  Row,
  sharesOf,
} from './kernel';

// ----------------------------------------------------------- what a change writes

/** The cell that holds a field, if a plain cell does. */
const cellOf = (type: RowType, field: string): string | undefined => {
  if (type === 'task' && /^(dueDay|dueWithTime|remindAt)$/.test(field)) return 'day';
  if (field.includes('.')) return undefined;
  const [kind, name] = ruleOf(type, field);
  if (kind === 'view') return `view/${field}`;
  return kind === 'with' ? name : kind === 'cell' || kind === 'own' ? field : undefined;
};

/** What a newer app put into a cell that several fields share stays in it. */
const withUnknown = (
  type: RowType,
  name: string,
  row: Row | undefined,
  value: unknown,
): unknown => {
  const rules = SCHEMA[type] as Record<string, string>;
  const old = Object.values(rules).includes(`with ${name}`) && row && read(row, name);
  const unknown = Object.entries(old || {}).filter(([field]) => !(field in rules));
  return unknown.length
    ? { ...Object.fromEntries(unknown), ...(value as object) }
    : value;
};

/** Cells of a newer app are not known here, so that they are missing says nothing. */
const isKnownCell = (type: RowType, name: string): boolean =>
  OPEN.has(type) ||
  name.includes('/') ||
  ['day', 'example'].includes(name) ||
  optionalCells(type).includes(name);

const isValueCell = (name: string): boolean =>
  name !== 'deleted' && !/^(pos|time|count|focus|b|bt|s|e)\//.test(name);

/** Every cell a restore has to clear, even if this device never saw it set. */
const optionalCells = (type: RowType): string[] => [
  ...new Set(
    Object.keys(SCHEMA[type])
      .map((field) => cellOf(type, field)!)
      .filter(Boolean)
      .concat(type === 'task' ? ['at', 'archived', 'backlog'] : []),
  ),
];

/** What a new entry has without anybody choosing it. */
const DEFAULTS: Partial<Record<RowType, object>> = { metric: DEFAULT_METRIC_FOR_DAY };

/** By then, a device that is online has heard what was done on another one. */
const NEWS_TAKE_MS = 60_000;

/** One field that a command writes, as far as two states cannot show it. */
export interface NamedWrite {
  /** Such as `task:<id>`. */
  entity: string;
  field: string;
  /** The command means only this; what else it changes is a side effect. */
  isOnly?: boolean;
  /** Counted up or down, or typed in. */
  number?: 'add' | 'set';
}

export interface Meaning {
  /**
   * The app wrote this by itself and not on request. It must not undo what a person did
   * elsewhere and this device had not seen.
   */
  isAutomatic?: boolean;
  /**
   * No command says what this is, such as the seconds that are being tracked or a habit
   * that is counted up. What is counted is a person's all the same.
   */
  isSilent?: boolean;
  /** How long ago that was, in ms. */
  silentFor?: number;
  writes?: readonly NamedWrite[];
  /** Cells that are no field of the app: notes of this engine about an entry. */
  notes?: ReadonlyMap<string, Cells>;
  /**
   * A backup is restored, or this device's data shall replace everything: all is written
   * again, so it wins over every older write, seen or not.
   */
  isReplacement?: boolean;
  /** Not in `now`, but not deleted either: their rows stay as they are. */
  missing?: ReadonlySet<string>;
}

/**
 * Writes what changed since `was`, with one stamp for the whole intent. Returns the number
 * of cells written.
 */
export const capture = (
  store: LocalStore,
  was: Flat,
  now: Flat,
  {
    isSilent = false,
    isAutomatic = isSilent,
    silentFor = 0,
    writes = [],
    notes,
    isReplacement: force = false,
    missing,
  }: Meaning = {},
): number => {
  const named = new Map<string, string[]>();
  const only = new Set<string>();
  const numbers = new Map<string, 'add' | 'set'>();
  for (const { entity, field, isOnly, number } of writes) {
    named.set(entity, [...(named.get(entity) ?? []), field]);
    if (isOnly && DEFECT.is !== 'allMeant') only.add(entity);
    if (number) numbers.set(entity, number);
  }
  let ofThisIntent: string | undefined;
  let written = 0;
  const writeAutomatic = (id: string, cells: Cells): void => {
    const row = store.rows.get(id);
    // An entry the app adds by itself only fills in what nobody has written: its copy may
    // have been finished, planned or deleted elsewhere long before its day (#12913).
    const isNew = !was.has(id);
    const mine: Row = {};
    // Deleting by itself takes back what this device has seen; what somebody wrote
    // meanwhile brings the entry back.
    const newestSeen = cells['deleted']
      ? [id, ...Object.keys(cells).map((c) => c.slice('gone/'.length))]
          .flatMap((x) => Object.values(store.rows.get(x) ?? {}))
          .reduce((max, [stamp]) => (stamp > max ? stamp : max), '')
      : undefined;
    for (const c in cells) {
      const stamp = store.clock.after(newestSeen ?? (isNew ? undefined : row?.[c]?.[0]));
      mine[c] = cells[c] === undefined ? [stamp] : [stamp, cells[c]];
    }
    written += store.add(id, mine);
  };
  const writeCounted = (id: string, cells: Cells): void => {
    if (isAutomatic && !isSilent) return writeAutomatic(id, cells);
    const n = Object.keys(cells).length;
    if (!n) return;
    if (isSilent) {
      // A timer goes on until it hears that its task was deleted. That is no reason to undo
      // the deletion, unless somebody worked on for longer. Nobody else writes these cells.
      const row = store.rows.get(id);
      // Not for a habit: there it was a tap.
      const isTimer = /^(task|tt):/.test(id);
      const before = store.clock.ago(silentFor + (isTimer ? NEWS_TAKE_MS : 0));
      const mine: Row = {};
      for (const c in cells) {
        const old = row?.[c]?.[0];
        const stamp = old && old >= before ? store.clock.after(old) : before;
        mine[c] = cells[c] === undefined ? [stamp] : [stamp, cells[c]];
      }
      written += store.add(id, mine);
      return;
    }
    written += n;
    store.write(id, cells, (ofThisIntent ??= store.clock.next()));
  };
  const write = (id: string, cells: Cells): void =>
    isAutomatic ? writeAutomatic(id, cells) : writeCounted(id, cells);
  /** What the plan needs so that reading the row back gives what the device shows. */
  const planCells = (row: Row | undefined, cells: Cells, changed: Cells): void => {
    if (!Object.keys(changed).some((c) => /^(day|at)$|^remind\//.test(c))) return;
    const at = row && (read(row, 'at') as [number, string] | undefined);
    // A time on another day is not read any more; clearing it could undo a time that
    // another device has set meanwhile for the day this one plans.
    if (!cells['at']) {
      if (at && at[1] === cells['day']) changed['at'] = undefined;
      else delete changed['at'];
    }
    // Where it is another day at that time, the row can name that one. A time is only read
    // with its own day, so the two are written together.
    const next = (c: string): unknown =>
      c in changed ? changed[c] : row && read(row, c);
    if (cells['at'] && (next('at') as [number, string])?.[1] !== next('day'))
      Object.assign(changed, { at: cells['at'], day: cells['day'] });
    const current = `remind/${(cells['at'] as [number])?.[0] ?? cells['day']}`;
    for (const c in changed)
      if (c.startsWith('remind/') && c !== current && !force) delete changed[c];
    if (row && !(current in cells) && read(row, current) !== undefined)
      changed[current] = undefined;
  };
  /**
   * What is shown as a main task can still name a parent: that was archived elsewhere, or
   * two devices put two tasks into each other. It would go back there some day. So with
   * what only a main task can do, it is one.
   */
  const becomesMain = (row: Row | undefined, cells: Cells, changed: Cells): void => {
    if (!row || !read(row, 'parentId')) return;
    changed['parentId'] = undefined;
    changed['projectId'] = cells['projectId'];
  };
  /** Moved to another project: the mark for the old one is not read any more. */
  const backlogCells = (row: Row | undefined, cells: Cells, changed: Cells): void => {
    if (!('backlog' in changed || 'projectId' in changed) || cells['backlog']) return;
    if (row && read(row, 'backlog') === cells['projectId'])
      changed['backlog'] = undefined;
    else delete changed['backlog'];
  };
  /**
   * The app also takes a deleted tag, project, provider or repeat setting out of everything
   * that points to it. Reading ignores such a pointer, so that is not written: it would
   * bring back entries that were deleted elsewhere, and be lost if the tag comes back.
   */
  const isPointerToNothing = (type: RowType, cell: string, before?: Cells): boolean => {
    if (DEFECT.is === 'clearPointers') return false;
    const isGone = (what: string): boolean => was.has(what) && !now.has(what);
    if (cell.startsWith('tag/')) return isGone(`tag:${cell.slice(4)}`);
    if (cell === 'repeatCfgId') return isGone(`repeat:${before?.[cell]}`);
    if (type === 'task' && cell.startsWith('issue'))
      return isGone(
        `provider:${(before?.['issue'] as Cells | undefined)?.['issueProviderId'] ?? before?.['issueProviderId']}`,
      );
    if (/^(projectId|defaultProjectId)$/.test(cell))
      return isGone(`project:${before?.[cell]}`);
    return false;
  };
  /** Things in a list keep their order: a new one comes last. */
  const numbered = (id: string, changed: Cells): void => {
    const names = Object.entries(SCHEMA[typeOf(id)]).flatMap(([, rule]) =>
      rule.startsWith('items ') ? [`${rule.slice(6)}/`] : [],
    );
    const row = store.rows.get(id) ?? {};
    const orderOf = (c: string): number | undefined =>
      (read(row, c) as { '#': number } | undefined)?.['#'];
    for (const prefix of names) {
      let last = Math.max(
        -1,
        ...Object.keys(row)
          .filter((c) => c.startsWith(prefix))
          .map((c) => orderOf(c) ?? -1),
      );
      for (const c in changed)
        if (c.startsWith(prefix) && changed[c])
          changed[c] = { ...(changed[c] as object), '#': orderOf(c) ?? ++last };
    }
  };

  for (const [id, cells] of now.cells) {
    const before = was.cells.get(id);
    const row = store.rows.get(id);
    const silent = now.silent.get(id) ?? [];
    const changed: Cells = {};
    if (before && !force) {
      for (const name of new Set([...Object.keys(before), ...Object.keys(cells)])) {
        if (!(name in cells) && silent.includes(name)) continue;
        if (same(before[name], cells[name])) continue;
        if (!isPointerToNothing(typeOf(id), name, before)) changed[name] = cells[name];
      }
      // Comparing states cannot see a write of the value that was already there
      // (locking a locked note, archiving a task without a schedule). A command
      // names the cells it writes, so take its word for it.
      for (const field of named.get(id) ?? []) {
        const cell = cellOf(typeOf(id), field);
        if (cell && !silent.includes(cell)) changed[cell] = cells[cell];
      }
    } else {
      const defaults = encode(typeOf(id), DEFAULTS[typeOf(id)] ?? {}).cells;
      for (const name in cells) {
        if (!force && !row && name in defaults && same(cells[name], defaults[name])) {
          // Two devices may start the same day's evaluation. What nobody chose must not
          // beat what somebody did.
          if (DEFECT.is !== 'realDefaults') {
            written += store.add(id, { [name]: [store.clock.after(), cells[name]] });
            continue;
          }
        }
        const isKnown = row && same(read(row, name), cells[name]);
        if (force || !isKnown) changed[name] = cells[name];
      }
      for (const name in row ?? {}) {
        if (!isKnownCell(typeOf(id), name)) continue;
        if (isValueCell(name) && !(name in cells) && read(row!, name) !== undefined) {
          if (!silent.includes(name)) changed[name] = undefined;
        }
      }
      for (const name of force ? optionalCells(typeOf(id)) : []) {
        if (!(name in cells) && !silent.includes(name)) changed[name] = undefined;
      }
      if (row && read(row, 'deleted')) changed['deleted'] = undefined;
    }
    if (typeOf(id) === 'task' && !force) {
      planCells(row, cells, changed);
      backlogCells(row, cells, changed);
      // Moved to a project: from now on it is nobody's subtask, whatever another device says.
      if (
        before &&
        'projectId' in changed &&
        !cells['parentId'] &&
        !only.has(id) &&
        DEFECT.is !== 'twoPlaces'
      )
        changed['parentId'] = undefined;
      if ('archived' in changed && !cells['parentId']) becomesMain(row, cells, changed);
      // It was archived with this task once and had left it before anybody noticed. Under it
      // again, the old mark would count.
      if (changed['parentId'] && !cells['archived'] && row && read(row, 'archived'))
        changed['archived'] = undefined;
    }
    // Its last subtask is gone, so its own estimate counts again. Nobody typed that.
    if (before && !force && 'timeEstimate' in changed && !('timeEstimate' in before)) {
      writeAutomatic(id, { timeEstimate: changed['timeEstimate'] });
      delete changed['timeEstimate'];
    }
    numbered(id, changed);
    for (const name in changed)
      changed[name] = withUnknown(typeOf(id), name, row, changed[name]);
    if (before && !force && only.has(id)) {
      // What a command changes beyond its purpose must not beat what a person chose.
      const purpose = (named.get(id) ?? []).map((field) => cellOf(typeOf(id), field));
      const aside = Object.keys(changed).filter((c) => !purpose.includes(c));
      writeAutomatic(id, Object.fromEntries(aside.map((c) => [c, changed[c]])));
      for (const c of aside) delete changed[c];
    }
    if (Object.keys(changed).length || !store.rows.has(id)) write(id, changed);
  }

  // What already was as the command says is not among the changes. It is meant all the same.
  for (const [id, fields] of force ? [] : named) {
    const row = now.cells.has(id) ? undefined : store.rows.get(id);
    const meant: Cells = {};
    for (const field of fields) {
      const cell = cellOf(typeOf(id), field);
      if (row && cell && cell in row) meant[cell] = read(row, cell);
    }
    if (Object.keys(meant).length) write(id, meant);
  }

  // The same for who gets a subtask.
  for (const [id, cells] of force ? [] : now.cells) {
    const parent = `task:${cells['parentId']}`;
    if (!id.startsWith('task:') || !cells['parentId']) continue;
    if (was.cells.get(id)?.['parentId'] === cells['parentId']) continue;
    const shown = now.cells.get(parent);
    const link: Cells = {};
    if (shown && !shown['parentId']) becomesMain(store.rows.get(parent), shown, link);
    if ('parentId' in link) write(parent, link);
  }

  /** What an entry was in, by the list whose places name it. */
  const homeOf = (flat: Flat, id: string, cell: string): string | undefined => {
    for (const l of flat.lists.values())
      if (l.cell === cell && l.in !== undefined && l.ids.includes(id)) return l.in;
    return undefined;
  };
  const isGone = (id: string): boolean =>
    was.has(id) && !now.has(id) && !missing?.has(id);
  const parentOfGone = (id: string): string =>
    `task:${was.cells.get(id)!['parentId'] ?? ''}`;
  /** The deleted project that this task or note was in. */
  const projectOfGone = (id: string): string | undefined => {
    const parent = parentOfGone(id);
    const home = was.cells.has(parent) ? parent : id;
    const project = `project:${was.cells.get(home)!['projectId']}`;
    return isGone(project) ? project : undefined;
  };
  /** The mark and what went with it, one cell per name: the names of two devices add up. */
  const graveOf = (names: string[]): Cells => ({
    deleted: true,
    ...Object.fromEntries(names.map((name) => [`gone/${name}`, true])),
  });
  const goneWith = new Map<string, string[]>();
  for (const id of was.cells.keys()) {
    if (!isGone(id) || !/^(task|note):/.test(id)) continue;
    const project = projectOfGone(id);
    // An archived task goes with its project without being named: there can be thousands.
    if (project && !was.cells.get(id)!['archived'])
      goneWith.set(project, [...(goneWith.get(project) ?? []), id]);
  }
  for (const id of was.cells.keys()) {
    if (!isGone(id)) continue;
    // A work session only ever moves to the archive, or goes with its project or tag.
    if (typeOf(id) === 'tt' && !force) continue;
    if (DEFECT.is !== 'deleteEach' && !force) {
      // Columns go and come back with their board, subtasks with their task, and tasks,
      // notes, sections and repeating tasks with their project.
      const type = typeOf(id);
      if (type === 'panel' && isGone(`board:${homeOf(was, id, 'pos/board')}`)) continue;
      if (type === 'section' && isGone(`project:${was.cells.get(id)!['contextId']}`))
        continue;
      if (type === 'repeat' && isGone(`project:${was.cells.get(id)!['projectId']}`))
        continue;
      if (type === 'project') {
        write(id, graveOf(goneWith.get(id) ?? []));
        continue;
      }
      if (type === 'note' && projectOfGone(id)) continue;
      if (type === 'task') {
        if (projectOfGone(id) || isGone(parentOfGone(id))) continue;
        write(id, graveOf(was.lists.get(`sub:${nameOf(id)}`)?.ids.filter(isGone) ?? []));
        continue;
      }
    }
    write(id, { deleted: true });
  }

  const namesIn = (row: Row): string[] => [
    ...new Set(
      Object.keys(row)
        .filter((c) => /^(time|count|focus|b|bt)\//.test(c))
        .map((c) => c.split('/').slice(0, 2).join('/')),
    ),
  ];
  /**
   * Time that was tracked on a task before it got subtasks stays there and is shown on the
   * first of them, see `project`. The app moves it, so what it shows is compared with that.
   */
  const shownElsewhere = (flat: Flat): Map<string, Record<string, number>> => {
    const moved = new Map<string, Record<string, number>>();
    if (/^(parentTime|moveTime)$/.test(DEFECT.is ?? '')) return moved;
    const add = (id: string, name: string, n: number): void => {
      const mine = moved.get(id) ?? {};
      mine[name] = (mine[name] ?? 0) + n;
      moved.set(id, mine);
    };
    for (const [key, { ids }] of flat.lists) {
      const parent = `task:${key.slice(4)}`;
      const row =
        key.startsWith('sub:') && ids.length ? store.rows.get(parent) : undefined;
      for (const name of row ? namesIn(row) : []) {
        const own = Math.max(0, readCounter(row!, name));
        if (own) add(parent, name, -own);
        if (own) add(ids[0], name, own);
      }
    }
    return moved;
  };
  const hasCounter = (row: Row, name: string): boolean => namesIn(row).includes(name);
  const movedBefore = shownElsewhere(was);
  const movedNow = shownElsewhere(now);
  const wrote: [string, Cells][] = [];
  for (const [id, counters] of now.counters) {
    const row = store.rows.get(id) ?? {};
    const before = was.counters.get(id);
    const [m0, m1] = [movedBefore.get(id) ?? {}, movedNow.get(id) ?? {}];
    const changed: Cells = {};
    for (const name of new Set([
      ...namesIn(row),
      ...[counters, m0, m1].flatMap((x) => Object.keys(x)),
    ])) {
      const old =
        before && DEFECT.is !== 'parentTime'
          ? (before[name] ?? 0) - (m0[name] ?? 0)
          : readCounter(row, name);
      const delta = (counters[name] ?? 0) - (m1[name] ?? 0) - old;
      // A work session that is in the archive here: no breaks beside it means nothing.
      if (!before && !force && typeOf(id) === 'tt' && !(name in counters)) continue;
      if (force || DEFECT.is === 'totalTime') {
        if (!force && delta === 0) continue;
        const base: CounterBase = {
          total: counters[name] ?? 0,
          seen: sharesOf(row, name),
        };
        changed[name] = base;
      } else if (delta === 0) {
        // A day with a 0 is not the same as no day, see `decode`.
        if (
          typeOf(id) === 'habit' &&
          name in counters &&
          !(name in (before ?? {})) &&
          !hasCounter(row, name)
        )
          changed[`${name}/${store.clock.device}`] = 0;
      } else {
        // Typed in, or taken away because a task was moved: doing that on two devices must
        // not count twice. What another device tracks meanwhile still comes on top.
        const raw = readCounter(row, name);
        // Below zero is only read with the time of the parent, see `project`. Without that one,
        // the number starts anew.
        const parent = store.rows.get(`task:${now.cells.get(id)?.['parentId']}`);
        const isCutOff =
          raw < 0 && raw < old && !(parent && readCounter(parent, name) > 0);
        const how = isCutOff
          ? 'set'
          : (numbers.get(id) ?? (delta < 0 && typeOf(id) === 'task' ? 'set' : 'add'));
        if (how === 'set' && DEFECT.is !== 'subtract') {
          const base: CounterBase = {
            total: (isCutOff ? old : raw) + delta,
            seen: sharesOf(row, name),
          };
          changed[name] = base;
        } else {
          const mine = `${name}/${store.clock.device}`;
          changed[mine] = ((read(row, mine) as number) ?? 0) + delta;
        }
      }
    }
    wrote.push([id, changed]);
  }
  for (const [id, changed] of wrote) writeCounted(id, changed);
  // Every device notes when it saw the day start and end; the earliest and the latest
  // count. Only an edit by hand can move a start back or an end forward.
  for (const [id, session] of now.sessions) {
    const before = was.sessions.get(id) ?? {};
    const changed: Cells = {};
    for (const edge of ['s', 'e'] as const) {
      const [old, value] = [before[edge], session[edge]];
      if (value === undefined || (value === old && !force)) continue;
      const isWider = old === undefined || (edge === 's' ? value < old : value > old);
      const isPlain = force || !isWider || DEFECT.is === 'newestSession';
      changed[isPlain ? edge : `${edge}/${store.clock.device}`] = value;
    }
    writeCounted(id, changed);
  }

  if (DEFECT.is === 'noOrder') return written;
  const homes = new Set<string>();
  for (const [key, list] of now.lists) {
    if (list.in !== undefined) for (const id of list.ids) homes.add(`${list.cell} ${id}`);
    if (!force && same(was.lists.get(key)?.ids ?? [], list.ids)) continue;
    const ids = list.ids.filter((id) => now.has(id));
    const posOf = (id: string): Pos | undefined => {
      const pos = read(store.rows.get(id) ?? {}, list.cell) as Pos | undefined;
      return pos && (list.in === undefined || pos[2] === list.in) ? pos : undefined;
    };
    for (const [id, [slot, fraction]] of repositions(ids, posOf))
      write(id, {
        [list.cell]: list.in === undefined ? [slot, fraction] : [slot, fraction, list.in],
      });
  }
  // Taken out of a section or folder that is still there.
  for (const list of was.lists.values()) {
    if (list.in === undefined || list.cell === 'pos/board') continue;
    const type = list.cell === 'pos/menu' ? 'folder' : 'section';
    if (list.in && !now.has(`${type}:${list.in}`)) continue;
    for (const id of list.ids)
      if (now.has(id) && !homes.has(`${list.cell} ${id}`))
        write(id, { [list.cell]: undefined });
  }
  for (const [id, cells] of notes ?? []) write(id, cells);
  return written;
};
