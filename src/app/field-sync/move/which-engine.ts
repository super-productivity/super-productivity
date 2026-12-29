import { FieldDb } from '../field-sync.db';
import { FIELD_DB_NAME } from '../is-field-sync.const';

const KEY = 'SUP_SYNC_ENGINE';
/** `back`: today's sync again, but its data still has to be fetched from the other one. */
export type Engine = 'today' | 'fields' | 'back';

/** Which engine this device runs. Read before the app starts. */
export const whichEngine = (): Engine =>
  (localStorage.getItem(KEY) as Engine | null) ?? 'today';

export const noteEngine = (engine: Engine): void => {
  if (engine === 'today') localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, engine);
};

/** The other engine, from the next moment on. Never resolves: the page goes away. */
export const startWith = (engine: Engine): Promise<never> => {
  noteEngine(engine);
  location.reload();
  return new Promise(() => undefined);
};

const TRACKED = 'SUP_SYNC_ENGINE_TRACKED_TASK';
/** Time tracking goes on after the restart. */
export const keepTracking = (taskId: string | null): void =>
  taskId ? sessionStorage.setItem(TRACKED, taskId) : undefined;
export const trackedBefore = (): string | null => {
  const taskId = sessionStorage.getItem(TRACKED);
  sessionStorage.removeItem(TRACKED);
  return taskId;
};

/** Somebody is writing something, or a question is open: not the moment for a restart. */
export const isBusy = (): boolean =>
  !!document.activeElement?.matches('input, textarea, [contenteditable="true"]') ||
  !!document.querySelector('mat-dialog-container');

/**
 * The note above can get lost without the data, and the app can be closed between the two.
 * The data decides, or the app would show what was there before the move. Creates no
 * database where there is none.
 */
export const checkEngine = async (): Promise<void> => {
  // Older browsers can't say what is there. Then only the note counts.
  if (!indexedDB.databases) return;
  const all = await indexedDB.databases();
  const isThere = all.some(({ name }) => name === FIELD_DB_NAME);
  const meta = isThere ? (await new FieldDb().start()).meta : undefined;
  const engine = meta?.wayBack
    ? 'back'
    : meta?.replayedUpTo !== undefined
      ? 'fields'
      : 'today';
  if (engine !== whichEngine()) await startWith(engine);
};
