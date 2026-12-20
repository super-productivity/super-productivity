import { Provider, signal } from '@angular/core';
import { NestedTaskService } from './nested-task.service';
import { Task } from './task.model';

/**
 * NestedTaskService with no nested subtasks, for component specs whose store
 * mock has no tasks state (the real service selects the task entities).
 */
export const provideEmptyNestedTaskService = (): Provider => {
  const targetById = signal<Readonly<Record<string, string | undefined>>>({});
  return {
    provide: NestedTaskService,
    useValue: {
      childrenById: signal<Readonly<Record<string, readonly Task[] | undefined>>>({}),
      targetById,
      canIndent: (): boolean => false,
      canAddUnder: (taskId: string): boolean => !targetById()[taskId],
      expandGroup: (): void => undefined,
      checkCanAddUnder: (): boolean => true,
    },
  };
};
