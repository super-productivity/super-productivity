import { PluginListenerHandle, registerPlugin } from '@capacitor/core';
import { Log } from '../../core/log';

/** Native side: `ios/App/App/BackgroundRefresh.swift`. Only registered on iOS. */
export interface BackgroundRefreshPlugin {
  addListener(
    eventName: 'refresh',
    listener: (event: { id: string }) => void,
  ): Promise<PluginListenerHandle>;
  /** Tells native that the web part is running, before it does any work. */
  answer(options: { id: string }): Promise<void>;
  /** Ends the background time. `result` goes into the log as it is. */
  finish(options: { id: string; result: string }): Promise<void>;
  /** Every wake-up so far: times and counts only. */
  readLog(): Promise<{ entries: Record<string, unknown>[] }>;
}

export const BackgroundRefresh =
  registerPlugin<BackgroundRefreshPlugin>('BackgroundRefresh');

// The reminder effects run on the synced state after their debounce (up to 1s),
// then hand the changes to iOS one by one.
export const REMINDERS_SETTLE_MS = 3000;
// They start this long after the app does (DELAY_SCHEDULE plus the debounce),
// which only matters when iOS had to start the app for this wake-up.
const REMINDERS_READY_AT_MS = 8000;

export interface IosBackgroundRefreshDeps {
  plugin: Pick<BackgroundRefreshPlugin, 'answer' | 'finish'>;
  sync: () => Promise<string>;
  msSinceAppStart: () => number;
}

/** Syncs once in the background time iOS granted, then gives the rest back. */
export const handleIosBackgroundRefresh = async (
  id: string,
  deps: IosBackgroundRefreshDeps,
): Promise<void> => {
  let result = 'ERROR';
  try {
    await deps.plugin.answer({ id });
    result = await deps.sync();
    const settleMs = Math.max(
      REMINDERS_SETTLE_MS,
      REMINDERS_READY_AT_MS - deps.msSinceAppStart(),
    );
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  } catch (e) {
    Log.err('iOS background refresh failed', e);
  } finally {
    await deps.plugin.finish({ id, result });
  }
};

/** The wake-up log as text, one line each, newest first. */
export const readBackgroundRefreshLog = async (
  plugin: Pick<BackgroundRefreshPlugin, 'readLog'> = BackgroundRefresh,
): Promise<string> => {
  const { entries } = await plugin.readLog();
  return [...entries]
    .reverse()
    .map(({ at, event, ...details }) => `${at} ${event} ${JSON.stringify(details)}`)
    .join('\n');
};
