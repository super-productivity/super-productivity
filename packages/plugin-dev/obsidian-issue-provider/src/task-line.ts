/** A task line of a note, in parts that can be changed one by one. */
export interface TaskLine {
  /** Quote marks, indentation, list marker and `[`. */
  readonly start: string;
  readonly status: string;
  /** `]` and the spaces after it. */
  readonly gap: string;
  readonly text: string;
  readonly blockId: string | null;
  /** Spaces at the end. */
  readonly end: string;
}

// The space after `]` tells a task from a link: `- [a](https://…)`.
const TASK_LINE = /^([\s>]*(?:[-*+]|\d+[.)]) +\[)(.)(\](?:\s+|$))(.*)$/su;
// Obsidian reads a block ID only at the end of a line, after a space.
const TEXT_AND_ID = /^(.*?)(?:(?:^| )\^([a-zA-Z0-9-]+))?(\s*)$/s;

export const parseTaskLine = (line: string): TaskLine | null => {
  const parts = TASK_LINE.exec(line);
  if (!parts) {
    return null;
  }
  const [, start, status, gap, rest] = parts;
  const [, text = '', blockId = null, end = ''] = TEXT_AND_ID.exec(rest) ?? [];
  return { start, status, gap, text, blockId, end };
};

export const formatTaskLine = (line: TaskLine): string => {
  const { start, status, gap, text, blockId, end } = line;
  const id = blockId === null ? '' : `${text ? ' ' : ''}^${blockId}`;
  return start + status + gap + text + id + end;
};

/** Done or cancelled. Every other status (`/`, `>`, …) is still to be done. */
export const isClosed = (line: TaskLine): boolean => 'xX-'.includes(line.status);
