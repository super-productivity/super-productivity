import {
  parseDueDay,
  parseDueTime,
  parseEstimateMinutes,
} from '../agent-capture/capture-schedule';

export const MAX_CHANGE_TITLE_LENGTH = 500;

/** What an assistant asks to change on one task. Absent fields stay as they are. */
export interface AssistantChange {
  id: string;
  title?: string;
  /** `YYYY-MM-DD`; null removes the planned day and time. */
  dueDate?: string | null;
  /** `HH:MM` on `dueDate`. */
  dueTime?: string;
  estimateMinutes?: number;
  addTagIds?: string[];
  removeTagIds?: string[];
  projectId?: string;
  isDone?: boolean;
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

const isOptional = (value: unknown, isValid: (v: unknown) => boolean): boolean =>
  value === undefined || isValid(value);

const isIdList = (value: unknown): boolean => Array.isArray(value) && value.every(isId);

const VALIDATORS: Record<keyof AssistantChange, (value: unknown) => boolean> = {
  id: isId,
  title: (v) =>
    typeof v === 'string' && !!v.trim() && v.length <= MAX_CHANGE_TITLE_LENGTH,
  dueDate: (v) => v === null || !!parseDueDay(v),
  dueTime: (v) => !!parseDueTime(v),
  estimateMinutes: (v) => !!parseEstimateMinutes(v),
  addTagIds: isIdList,
  removeTagIds: isIdList,
  projectId: isId,
  isDone: (v) => typeof v === 'boolean',
};

/**
 * Accepts exactly the fields above. An invalid or unknown one (notes above all:
 * an assistant never writes those) rejects the whole request.
 */
export const parseAssistantChange = (body: unknown): AssistantChange | undefined => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined;
  }
  const change = body as Record<string, unknown>;
  const isValid =
    isId(change.id) &&
    Object.keys(change).every(
      (key) =>
        Object.prototype.hasOwnProperty.call(VALIDATORS, key) &&
        isOptional(change[key], VALIDATORS[key as keyof AssistantChange]),
    ) &&
    (change.dueTime === undefined || typeof change.dueDate === 'string');
  return isValid ? (body as AssistantChange) : undefined;
};
