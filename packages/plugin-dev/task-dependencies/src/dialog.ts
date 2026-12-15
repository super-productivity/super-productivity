/**
 * Markup and form reading for the "Blocked by…" dialog opened from the task
 * context menu. The host renders `htmlContent` in its own DOM (sanitized), and
 * plugin.js runs in that same page, so the Save handler reads the form directly.
 */
import { escapeHtml, LabelTask } from './labels';

export const ADD_SELECT_ID = 'task-deps-add';
export const BLOCKER_CHECKBOX_NAME = 'task-deps-blocker';

export interface DialogText {
  currentBlockers: string;
  none: string;
  addBlocker: string;
  choose: string;
  done: string;
}

/** Dialog body: current blockers as checkboxes (uncheck = remove) + one picker to add. */
export const buildDialogHtml = (opts: {
  blockers: readonly LabelTask[];
  groups: readonly { label: string; tasks: readonly LabelTask[] }[];
  text: DialogText;
}): string => {
  const { blockers, groups, text } = opts;
  const blockerItems = blockers.length
    ? blockers
        .map(
          (b) =>
            `<li><label><input type="checkbox" name="${BLOCKER_CHECKBOX_NAME}" value="${escapeHtml(b.id)}" checked> ` +
            `${escapeHtml(b.title)}${b.isDone ? ` (${escapeHtml(text.done)})` : ''}</label></li>`,
        )
        .join('')
    : `<li>${escapeHtml(text.none)}</li>`;
  const options = groups
    .map(
      (g) =>
        `<optgroup label="${escapeHtml(g.label)}">` +
        g.tasks
          .map(
            (t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.title)}</option>`,
          )
          .join('') +
        '</optgroup>',
    )
    .join('');
  return (
    `<p><strong>${escapeHtml(text.currentBlockers)}</strong></p>` +
    `<ul style="list-style:none;padding-left:0">${blockerItems}</ul>` +
    `<p><label for="${ADD_SELECT_ID}">${escapeHtml(text.addBlocker)}</label></p>` +
    `<select id="${ADD_SELECT_ID}" style="width:100%">` +
    `<option value="">${escapeHtml(text.choose)}</option>${options}</select>`
  );
};

/** Read the user's choices from the rendered dialog. */
export const readDialogForm = (
  root: ParentNode,
): { removeIds: string[]; addId: string | null } => {
  const unchecked = root.querySelectorAll<HTMLInputElement>(
    `input[name="${BLOCKER_CHECKBOX_NAME}"]:not(:checked)`,
  );
  const select = root.querySelector<HTMLSelectElement>(`#${ADD_SELECT_ID}`);
  return {
    removeIds: Array.from(unchecked, (el) => el.value),
    addId: select?.value || null,
  };
};
