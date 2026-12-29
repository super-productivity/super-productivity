import { FieldDb } from '../field-sync.db';
import { FIELD_DB_NAME } from '../is-field-sync.const';

const KEY = 'SUP_IS_FIELD_SYNC';

/** Which of the two engines this device runs. Read once, before the app starts. */
export const isMovedDevice = (): boolean => localStorage.getItem(KEY) === 'true';

/** The other engine, from the next moment on. Never resolves: the page goes away. */
export const startWith = (isFieldSync: boolean): Promise<never> => {
  if (isFieldSync) localStorage.setItem(KEY, 'true');
  else localStorage.removeItem(KEY);
  location.reload();
  return new Promise(() => undefined);
};

/** Whether this device has moved, by its data. Creates no database. */
const hasMoved = async (): Promise<boolean> => {
  const all = (await indexedDB.databases?.()) ?? [];
  if (!all.some(({ name }) => name === FIELD_DB_NAME)) return false;
  const { meta } = await new FieldDb().start();
  return meta?.replayedUpTo !== undefined && !meta.wayBack;
};

/**
 * The note above can get lost without the data, and the app can be closed between the two.
 * The data decides, or the app would show what was there before the move.
 */
export const checkEngine = async (): Promise<void> => {
  if ((await hasMoved()) !== isMovedDevice()) await startWith(!isMovedDevice());
};
