import { T } from '../../../t.const';

export interface FixedShortcut {
  labelKey: string;
  combo: string;
}

// Shortcuts that are hardcoded in the app and cannot be rebound in the settings.
// Listed here so the `?` dialog is a complete cheat sheet. Keep in sync with:
//  - features/tasks/task-shortcut.service.ts (Enter, arrows, Ctrl+C, Ctrl+Enter, Escape, selection)
//  - ui/collapsible/collapsible.component.ts (Shift+Left/Right on group headers)
//  - features/planner/planner-task/planner-task.component.ts (Ctrl+Shift+Left/Right)
//  - features/tasks/add-task-bar/add-task-bar.component.ts (Ctrl+Enter, Ctrl+1..9)
export const FIXED_SHORTCUTS: readonly FixedShortcut[] = [
  { labelKey: T.GCF.KEYBOARD.FIXED_EDIT_TITLE, combo: 'Enter' },
  { labelKey: T.GCF.KEYBOARD.FIXED_NAVIGATE_UP_DOWN, combo: 'ArrowUp / ArrowDown' },
  { labelKey: T.GCF.KEYBOARD.FIXED_NAVIGATE_LEFT_RIGHT, combo: 'ArrowLeft / ArrowRight' },
  { labelKey: T.GCF.KEYBOARD.FIXED_ADD_SUB_TASK, combo: 'Ctrl+Enter' },
  { labelKey: T.GCF.KEYBOARD.FIXED_COPY_AS_CHECKLIST, combo: 'Ctrl+C' },
  { labelKey: T.GCF.KEYBOARD.FIXED_ESCAPE, combo: 'Escape' },
  {
    labelKey: T.GCF.KEYBOARD.FIXED_EXTEND_SELECTION,
    combo: 'Shift+ArrowUp / Shift+ArrowDown',
  },
  { labelKey: T.GCF.KEYBOARD.FIXED_SELECT_ALL, combo: 'Ctrl+A' },
  {
    labelKey: T.GCF.KEYBOARD.FIXED_TOGGLE_ALL_GROUPS,
    combo: 'Shift+ArrowLeft / Shift+ArrowRight',
  },
  {
    labelKey: T.GCF.KEYBOARD.FIXED_PLANNER_MOVE_DAY,
    combo: 'Ctrl+Shift+ArrowLeft / Ctrl+Shift+ArrowRight',
  },
  { labelKey: T.GCF.KEYBOARD.FIXED_ADD_BAR_NOTE, combo: 'Ctrl+Enter' },
  { labelKey: T.GCF.KEYBOARD.FIXED_ADD_BAR_OPTIONS, combo: 'Ctrl+1 … Ctrl+9' },
];
