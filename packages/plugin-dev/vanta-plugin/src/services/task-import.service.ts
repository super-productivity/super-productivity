import type { PluginAPI, Task } from '@super-productivity/plugin-api';
import type { VantaManagerItem } from '../domain/vanta-item';
import { mapVantaItemToTask, markerForSourceKey } from '../mapping/vanta-task-mapper';

const VANTA_TAG_TITLE = 'Vanta';

export class TaskImportService {
  constructor(private readonly api: PluginAPI) {}

  async createTaskFromVantaItem(item: VantaManagerItem): Promise<string | null> {
    const draft = mapVantaItemToTask(item);
    const existing = await this.findExistingTask(draft.sourceKey);

    if (existing) {
      this.api.showSnack({
        msg: 'A task already exists for this Vanta item.',
        type: 'INFO',
      });
      await this.api.selectTask(existing.id);
      return existing.id;
    }

    const tagId = await this.ensureVantaTagId();
    const taskId = await this.api.addTask({
      title: draft.title,
      notes: draft.notes,
      tagIds: [tagId],
    });

    if (draft.deadlineDay) {
      await this.api.updateTask(taskId, { deadlineDay: draft.deadlineDay });
    }

    this.api.showSnack({
      msg: 'Vanta task created.',
      type: 'SUCCESS',
    });

    await this.api.selectTask(taskId);
    return taskId;
  }

  private async findExistingTask(sourceKey: string): Promise<Task | undefined> {
    const [active, archived] = await Promise.all([
      this.api.getTasks(),
      this.api.getArchivedTasks(),
    ]);
    const marker = markerForSourceKey(sourceKey);

    return [...active, ...archived].find((task) => task.notes?.includes(marker));
  }

  private async ensureVantaTagId(): Promise<string> {
    const tags = await this.api.getAllTags();
    const existing = tags.find(
      (tag) => tag.title.trim().toLowerCase() === VANTA_TAG_TITLE.toLowerCase(),
    );

    if (existing) {
      return existing.id;
    }

    return this.api.addTag({ title: VANTA_TAG_TITLE });
  }
}
