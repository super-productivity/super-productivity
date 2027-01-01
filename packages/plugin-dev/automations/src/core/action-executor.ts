import { PluginAPI } from '@super-productivity/plugin-api';
import { Action, TaskEvent } from '../types';
import { AutomationRegistry } from './registry';
import { AutomationContext } from './definitions';
import { DataCache } from './data-cache';

export class ActionExecutor {
  constructor(
    private plugin: PluginAPI,
    private registry: AutomationRegistry,
    private dataCache: DataCache,
  ) {}

  async executeAll(actions: Action[], event: TaskEvent) {
    for (const [index, action] of actions.entries()) {
      // The index keeps several "create task" actions of one rule apart.
      const newTaskId = event.runId && `${event.runId}_${index}`;
      await this.executeAction(action, event, newTaskId);
    }
  }

  private async executeAction(action: Action, event: TaskEvent, newTaskId?: string) {
    const actionImpl = this.registry.getAction(action.type);
    if (!actionImpl) {
      this.plugin.log.warn(`[Automation] Unknown action type: ${action.type}`);
      return;
    }

    const context: AutomationContext = {
      plugin: this.plugin,
      dataCache: this.dataCache,
      newTaskId,
    };
    try {
      await actionImpl.execute(context, event, action.value);
    } catch (e) {
      this.plugin.log.error(`[Automation] Action ${action.type} failed: ${e}`);
    }
  }
}
