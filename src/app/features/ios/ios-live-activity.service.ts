import { Injectable } from '@angular/core';
import { Log } from '../../core/log';
import { Task } from '../tasks/task.model';
import { TrackedTaskActivity } from './ios-live-activity-bridge';

@Injectable({ providedIn: 'root' })
export class IosLiveActivityService {
  private readonly _activity = TrackedTaskActivity;

  async syncCurrentTask(task: Pick<Task, 'id' | 'title'> | null): Promise<void> {
    try {
      if (task) {
        await this._activity.sync({ taskId: task.id, title: task.title });
      } else {
        await this._activity.stop();
      }
    } catch {
      // Task titles are user content; keep native bridge failures out of logs.
      Log.err('Failed to sync iOS Live Activity');
    }
  }
}
