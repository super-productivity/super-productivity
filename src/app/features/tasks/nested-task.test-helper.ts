import { Provider, signal } from '@angular/core';
import { NestedTaskService } from './nested-task.service';
import { Task } from './task.model';

/**
 * NestedTaskService with no nested subtasks, for component specs whose store
 * mock has no tasks state (the real service selects the task entities).
 */
export const provideEmptyNestedTaskService = (): Provider => ({
  provide: NestedTaskService,
  useValue: {
    childrenById: signal<Readonly<Record<string, readonly Task[] | undefined>>>({}),
    targetById: signal<Readonly<Record<string, string | undefined>>>({}),
    getStoredSubTaskIds: (): readonly string[] => [],
    canIndent: (): boolean => false,
  },
});
