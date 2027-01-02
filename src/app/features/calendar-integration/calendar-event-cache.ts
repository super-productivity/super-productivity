import { ScheduleCalendarMapEntry } from '../schedule/schedule.model';
import { LS } from '../../core/persistence/storage-keys.const';
import { loadFromRealLs, saveToRealLs } from '../../core/persistence/local-storage';

/**
 * Local-only view cache for calendar events (iCal and plugin providers).
 *
 * IndexedDB keeps full history out of the ~5 MB localStorage quota. jsdom
 * tests without indexedDB fall back to the legacy localStorage key.
 */
const DB_NAME = 'sp-calendar-events-cache';
const STORE_NAME = 'entries';
const KEY = 'all';

const hasIdb = (): boolean => typeof indexedDB !== 'undefined';

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
  });

const withStore = async <T>(
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> => {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const req = fn(tx.objectStore(STORE_NAME));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
};

export const loadCalendarEventsCache = async (): Promise<ScheduleCalendarMapEntry[]> => {
  if (!hasIdb()) {
    const cached = loadFromRealLs(LS.CAL_EVENTS_CACHE);
    return Array.isArray(cached) ? (cached as ScheduleCalendarMapEntry[]) : [];
  }
  try {
    const value = await withStore<ScheduleCalendarMapEntry[] | undefined>(
      'readonly',
      (store) => store.get(KEY),
    );
    if (Array.isArray(value)) return value;
    // One-time migration from the old localStorage cache.
    const legacy = loadFromRealLs(LS.CAL_EVENTS_CACHE);
    if (Array.isArray(legacy) && legacy.length > 0) {
      await saveCalendarEventsCache(legacy as ScheduleCalendarMapEntry[]);
      localStorage.removeItem(LS.CAL_EVENTS_CACHE);
      return legacy as ScheduleCalendarMapEntry[];
    }
    return [];
  } catch {
    return [];
  }
};

export const saveCalendarEventsCache = async (
  entries: ScheduleCalendarMapEntry[],
): Promise<void> => {
  if (!hasIdb()) {
    saveToRealLs(LS.CAL_EVENTS_CACHE, entries);
    return;
  }
  try {
    await withStore('readwrite', (store) => store.put(entries, KEY));
  } catch {
    // Cache writes are best-effort; the next poll retries.
  }
};
