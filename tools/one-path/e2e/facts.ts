import { State } from './device';

/** What a person can see of an account, one line per fact, so that two devices can be compared. */

const TIMES = /^(created|doneOn|lastModified|updated|createdAt|color)$/;
const HIDDEN =
  // `modified` is the clock of whoever applies a change, so today's devices differ in it, too.
  /^(modified|currentTaskId|selectedTaskId|taskDetailTargetPanel|lastCurrentTaskId|isDataLoaded|_hideSubTasksMode|reminderId)$/;

const isEmpty = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  v === '' ||
  (Array.isArray(v) && !v.length) ||
  (typeof v === 'object' && !Object.keys(v as object).length);

const flatten = (
  out: Map<string, string>,
  path: string,
  v: any,
  withTimes: boolean,
): void => {
  if (isEmpty(v)) return;
  if (typeof v !== 'object' || Array.isArray(v))
    return void out.set(path, JSON.stringify(v));
  for (const [k, x] of Object.entries(v))
    if (!HIDDEN.test(k) && (withTimes || !TIMES.test(k)))
      flatten(out, `${path}.${k}`, x, withTimes);
};

/** `byTitle` puts titles in place of ids and leaves times out: to compare two accounts. */
export const factsOf = (state: State, byTitle = false): Map<string, string> => {
  const out = new Map<string, string>();
  const archive = {
    ...state.archiveOld?.task?.entities,
    ...state.archiveYoung?.task?.entities,
  };
  const lists: Record<string, any> = {
    task: state.task.entities,
    archived: archive,
    project: state.project.entities,
    tag: state.tag.entities,
    note: state.note.entities,
    repeat: state.taskRepeatCfg.entities,
    section: state.section?.entities ?? {},
    counter: state.simpleCounter?.entities ?? {},
    planner: state.planner?.days ?? {},
  };
  const names = new Map<string, string>();
  if (byTitle)
    for (const list of [
      lists.task,
      archive,
      lists.project,
      lists.tag,
      lists.note,
      lists.repeat,
    ])
      for (const e of Object.values<any>(list ?? {}))
        names.set(e.id, `<${e.title ?? e.content ?? e.id}>`);
  const swap = (v: string): string => {
    let text = v;
    for (const [id, title] of names)
      if (text.includes(id)) text = text.split(id).join(title);
    return text;
  };
  for (const [kind, list] of Object.entries(lists))
    for (const [id, entry] of Object.entries<any>(list ?? {})) {
      const lines = new Map<string, string>();
      flatten(lines, `${kind} ${id}`, entry, !byTitle);
      for (const [k, v] of lines) out.set(byTitle ? swap(k) : k, byTitle ? swap(v) : v);
    }
  return out;
};

/** Lines like `task <x>.title: "a" | "b"`, or an empty list. */
export const differences = (a: Map<string, string>, b: Map<string, string>): string[] => {
  const all = new Set([...a.keys(), ...b.keys()]);
  return [...all]
    .filter((k) => a.get(k) !== b.get(k))
    .map((k) => `${k}: ${a.get(k) ?? '-'} | ${b.get(k) ?? '-'}`)
    .sort();
};

/**
 * Two times that also differ between ordinary devices: when each made its list of Today, and
 * when a task was done. The app that does it stamps a few milliseconds before the change that the
 * others get, until it is opened again.
 */
export const isOnlyTheClock = (difference: string): boolean =>
  /(tag TODAY\.created|\.doneOn): \d+ \| \d+$/.test(difference);

/**
 * The planner's list of a day, or the same tasks in another order. Ordinary devices differ in these
 * as often, so they are recorded and compared with the control. A task that is only in one of two
 * lists is something else, except in the planner, whose lists the app no longer trusts itself.
 */
export const isOnlyOrder = (difference: string): boolean => {
  if (/^\w+: planner /.test(difference)) return true;
  const lists = /\.(?:taskIds|subTaskIds): (\[.*\]) \| (\[.*\])$/.exec(difference);
  if (!lists) return false;
  const [a, b] = lists.slice(1).map((l) => (JSON.parse(l) as string[]).sort().join());
  return a === b;
};
