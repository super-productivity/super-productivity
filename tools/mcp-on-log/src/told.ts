import { StateSnapshotService } from '../../../src/app/op-log/backup/state-snapshot.service';
import { AppHost } from './app-host';

/**
 * What an assistant has set lately. If a device has something else there now, the assistant hears
 * it once, as the person's own change can win over its one.
 */
export interface Told {
  entries: Record<string, { kind: Kind; at: number; fields: Fields; isGone?: boolean }>;
  /** As it was before the last answer, in case that one got lost. */
  before?: Told;
}
type Kind = 'task' | 'project' | 'tag' | 'note' | 'taskRepeatCfg';
type Fields = Record<string, unknown>;

const DAYS = 14 * 86_400_000;
const KINDS: Record<string, Kind> = {
  change_project: 'project',
  change_tag: 'tag',
  notes: 'note',
  repeating_tasks: 'taskRepeatCfg',
};
const isEmpty = (v: unknown): boolean =>
  !v || (typeof v === 'object' && !Object.keys(v).length);
const same = (a: unknown, b: unknown): boolean =>
  (isEmpty(a) && isEmpty(b)) ||
  JSON.stringify(Array.isArray(a) ? [...a].sort() : a) ===
    JSON.stringify(Array.isArray(b) ? [...b].sort() : b);

/** Tracking goes on, so only less time than the assistant knows of is news. */
const isStill = (field: string, told: unknown, now: unknown): boolean =>
  field === 'timeSpentOnDay'
    ? Object.entries((told ?? {}) as Record<string, number>).every(
        ([day, ms]) => (((now ?? {}) as Record<string, number>)[day] ?? 0) >= ms,
      )
    : same(told, now);

const entityOf = (host: AppHost, kind: Kind, id: string): Fields | undefined =>
  (
    host.get(StateSnapshotService).getStateSnapshot()[kind] as unknown as {
      entities: Record<string, Fields>;
    }
  ).entities[id];

export const whatChanged = (
  host: AppHost,
  { entries }: Told,
): {
  isNew: boolean;
  about: object;
  told: Told;
  remember: (tool: string, args: Fields, result: unknown) => void;
} => {
  const next: Told = { entries: {} };
  const problems: { id: string; problem: string }[] = [];
  for (const [id, entry] of Object.entries(entries)) {
    if (entry.at < Date.now() - DAYS) continue;
    const now = entityOf(host, entry.kind, id);
    const changed = Object.keys(entry.fields).filter(
      (f) => now && !isStill(f, entry.fields[f], now[f]),
    );
    if (entry.isGone ? now : changed.length)
      problems.push({
        id,
        problem: entry.isGone
          ? 'It is back: somebody has changed it on a device.'
          : `Changed on a device since: ${changed.join(', ')}. What is there now stays.`,
      });
    // Done and then put into the archive is what happens every day.
    else if (!now && !entry.isGone && !entry.fields['isDone'])
      problems.push({
        id,
        problem: 'It is not there any more, a device has removed it.',
      });
    else next.entries[id] = entry;
  }
  const self = {
    isNew: Object.keys(next.entries).length !== Object.keys(entries).length,
    about: problems.length ? { earlierChanges: [{ problems }] } : {},
    told: next,
    remember: (tool: string, args: Fields, result: unknown): void => {
      const kind = KINDS[tool] ?? 'task';
      const keep = (id: unknown, asked: Fields, isGone = false): void => {
        const now = entityOf(host, kind, String(id));
        if (!now !== isGone) return;
        const fields: Fields = { ...(isGone ? {} : next.entries[String(id)]?.fields) };
        // As the app has it: it can round or drop what was asked for.
        for (const f of Object.keys(asked)) if (now && f in now) fields[f] = now[f];
        next.entries[String(id)] = { kind, at: Date.now(), fields, isGone };
        self.isNew = true;
      };
      const results = ((result as Fields)['results'] ?? []) as Fields[];
      const list = (args['tasks'] ?? []) as Fields[];
      list.forEach((t, i) => keep(t['id'] ?? results[i]?.['id'], t));
      if (tool === 'track_time') keep(args['id'], { timeSpentOnDay: true });
      const isGone = tool === 'delete_tasks' || tool === 'archive_tasks';
      for (const id of (args['ids'] ?? []) as string[]) keep(id, {}, isGone);
      if (KINDS[tool])
        keep(
          args['id'] ?? (result as Fields)['id'],
          { ...args, ...(args['settings'] as object) },
          !!args['isDelete'],
        );
    },
  };
  return self;
};
