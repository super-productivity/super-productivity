/**
 * Local-only cache for CalDAV calendar resources.
 *
 * Kept out of Super Productivity's synced state/backups on purpose: sync tokens
 * and ETags describe this device's cached copy, and a large history cache must
 * not bloat sync. Uses IndexedDB in the app and an in-memory fallback in tests
 * (jsdom has no IndexedDB).
 */

import type { PluginSearchResult } from '@super-productivity/plugin-api';

export interface CachedResource {
  etag?: string;
  ical: string;
  events?: PluginSearchResult[];
}

export interface CachedCalendar {
  key: string;
  syncToken?: string;
  ctag?: string;
  color?: string;
  expandedStartMs?: number;
  expandedEndMs?: number;
  resources: Record<string, CachedResource>;
  updatedAt: number;
}

const DB_NAME = 'sp-caldav-calendar-cache';
const STORE_NAME = 'calendars';
const DB_VERSION = 1;
const memoryCache = new Map<string, CachedCalendar>();

const hasIndexedDb = (): boolean => typeof indexedDB !== 'undefined';

const openDb = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' });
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

export const loadCalendarCache = async (
  key: string,
): Promise<CachedCalendar | null> => {
  if (!hasIndexedDb()) return memoryCache.get(key) ?? null;
  try {
    const value = await withStore<CachedCalendar | undefined>(
      'readonly',
      (store) => store.get(key),
    );
    return value ?? null;
  } catch {
    return memoryCache.get(key) ?? null;
  }
};

export const saveCalendarCache = async (value: CachedCalendar): Promise<void> => {
  memoryCache.set(value.key, value);
  if (!hasIndexedDb()) return;
  try {
    await withStore('readwrite', (store) => store.put(value));
  } catch {
    // Fall back to the in-memory copy if IndexedDB is unavailable/quota-full.
  }
};

export const deleteCalendarCache = async (key: string): Promise<void> => {
  memoryCache.delete(key);
  if (!hasIndexedDb()) return;
  try {
    await withStore('readwrite', (store) => store.delete(key));
  } catch {
    // ignore
  }
};
