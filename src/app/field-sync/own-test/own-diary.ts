import { Injector } from '@angular/core';
import { ClientIdService } from '../../core/util/client-id.service';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import { getAppVersionStr } from '../../util/get-app-version-str';
import { FieldSyncEngineService } from '../field-sync-engine.service';
import { allFacts, Facts } from './facts';
import { EntryNotes, NotebookHead, placeOf } from './notebook';

/** What one device hands in. Read by `tools/field-sync/own-test/judge.mjs`. */
export interface OwnDiary {
  format: 1;
  device: { id: string; name: string; system: string; version: string };
  savedAt: number;
  head: NotebookHead;
  /** How many entries wait to be sent. */
  unsent: number;
  /** What the screen shows and the engine's own rows don't. */
  screen: string[];
  /** Tasks that are in no list. */
  lost: string[];
  start: Record<string, string>;
  notes: Record<string, EntryNotes>;
  /** Everything as it is now. */
  entries: Record<string, Facts>;
}

const NAME_KEY = 'OWN_TEST_DEVICE_NAME';
const systemName = (): string =>
  (/Android|iPhone|iPad|Mac|Windows|Linux/.exec(navigator.userAgent) ?? ['Unknown'])[0] +
  (/Electron/.test(navigator.userAgent) ? ' app' : '');

export const deviceName = (): string => localStorage.getItem(NAME_KEY) || systemName();
export const nameDevice = (name: string): void => {
  if (name.trim()) localStorage.setItem(NAME_KEY, name.trim().slice(0, 40));
};

export const readOwnDiary = async (injector: Injector): Promise<OwnDiary> => {
  const engine = injector.get(FieldSyncEngineService);
  const { notebook } = engine;
  if (!notebook) throw new Error('This app keeps no diary');
  // First: it also writes down the seconds that are being tracked.
  const all = await engine.check();
  const old = new Set(notebook.head.screenAtStart ?? []);
  const screen = all.filter((line) => !old.has(placeOf(line))).slice(0, 50);
  await engine.flush();
  const state = await injector.get(StateSnapshotService).getStateSnapshotAsync();
  const { entries, lost } = allFacts(state);
  return {
    format: 1,
    device: {
      id: await injector.get(ClientIdService).getOrGenerateClientId(),
      name: deviceName(),
      system: systemName(),
      version: getAppVersionStr(),
    },
    savedAt: engine.serverNow(),
    head: notebook.head,
    unsent: engine.unsentCount,
    screen,
    lost,
    start: notebook.start,
    notes: Object.fromEntries(notebook.entries),
    entries,
  };
};
