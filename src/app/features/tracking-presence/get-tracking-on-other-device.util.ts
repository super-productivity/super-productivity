import { RemoteSessionView } from './tracking-presence.model';

export interface TrackingOnOtherDevice {
  taskId: string | null;
  deviceLabel: string;
  sinceTs: number;
  isPausedForIdle: boolean;
}

/**
 * The session another device holds (SuperSync presence), so clients that start
 * tracking on their own (e.g. Parallel Code) can leave it alone instead of
 * taking it over. An idle pause counts too: the idle dialog there may still
 * credit the gap to the task, so tracking here meanwhile would count the same
 * time twice.
 *
 * Null while this device tracks, when the other device stopped, or once its
 * session went stale — a stale session must not block tracking here forever.
 */
export const getTrackingOnOtherDevice = (
  view: RemoteSessionView | null,
): TrackingOnOtherDevice | null => {
  const p = view?.session.payload;
  if (!view || view.isStale || !p) {
    return null;
  }
  if (p.state !== 'tracking' && p.reason !== 'idle') {
    return null;
  }
  return {
    taskId: p.taskId,
    deviceLabel: p.deviceLabel,
    sinceTs: p.sinceTs,
    isPausedForIdle: p.state !== 'tracking',
  };
};
