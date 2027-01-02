import { registerPlugin } from '@capacitor/core';

export interface TrackedTaskActivityPlugin {
  sync(options: { taskId: string; title: string }): Promise<void>;
  stop(): Promise<void>;
}

export const TrackedTaskActivity =
  registerPlugin<TrackedTaskActivityPlugin>('TrackedTaskActivity');
