/** Shared helpers for showing tasks as text in dialogs and the iframe UI. */

export interface LabelTask {
  id: string;
  title: string;
  projectId: string | null;
  isDone: boolean;
}

export const escapeHtml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Group tasks by project title for a picker, current project first, then by
 * project title. Tasks without a project go under `noProjectLabel`.
 */
export const groupByProject = <T extends LabelTask>(
  tasks: readonly T[],
  projectTitles: ReadonlyMap<string, string>,
  currentProjectId: string | null,
  noProjectLabel: string,
): { label: string; tasks: T[] }[] => {
  const groups = new Map<string, T[]>();
  for (const t of tasks) {
    const key = t.projectId ?? '';
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  const label = (key: string): string => projectTitles.get(key) ?? noProjectLabel;
  return [...groups.entries()]
    .sort(([a], [b]) =>
      a === (currentProjectId ?? '')
        ? -1
        : b === (currentProjectId ?? '')
          ? 1
          : label(a).localeCompare(label(b)),
    )
    .map(([key, list]) => ({ label: label(key), tasks: list }));
};
