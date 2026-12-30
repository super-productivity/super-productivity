import { DEFAULT_TASK, HideSubTasksMode, Task, TaskCopy } from '../task.model';
import { addSubTask } from '../store/task.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  getAddSubTaskCopyActions,
  getSubTaskCopies,
  getTaskCopyFields,
  TASK_COPY_RULES,
} from './copy-task';

const NOW = 1_800_000_000_000;
const LATER = NOW + 3_600_000;
const EARLIER = NOW - 3_600_000;

/** `Required`: a new field has to be added here as well. */
const FULL_TASK: Required<TaskCopy> = {
  id: 'original',
  title: 'Trip',
  notes: 'Some notes',
  created: EARLIER,
  modified: EARLIER,
  updated: EARLIER,
  timeSpent: 60_000,
  timeSpentOnDay: { ['2027-01-14']: 60_000 },
  timeEstimate: 120_000,
  projectId: 'project',
  parentId: 'parent',
  subTaskIds: ['sub'],
  nestedUnderId: 'sibling',
  repeatCfgId: 'repeat',
  tagIds: ['tag', 'TODAY'],
  attachments: [{ id: 'link', type: 'LINK', path: 'https://example.test' }],
  priority: 2,
  isDone: true,
  doneOn: EARLIER,
  wontDoOn: EARLIER,
  dueDay: '2027-01-20',
  dueWithTime: LATER,
  hasPlannedTime: true,
  remindAt: LATER - 1,
  reminderId: 'legacy-reminder',
  deadlineDay: '2027-01-21',
  deadlineWithTime: LATER + 2,
  deadlineRemindAt: LATER + 1,
  issueId: '42',
  issueProviderId: 'provider',
  issueType: 'GITHUB',
  issueWasUpdated: true,
  issueLastUpdated: EARLIER,
  issueAttachmentNr: 1,
  issueTimeTracked: { ['2027-01-14']: 60_000 },
  issuePoints: 3,
  issueLastSyncedValues: { title: 'Trip' },
  _hideSubTasksMode: HideSubTasksMode.HideAll,
};

const task = (id: string, changes: Partial<Task> = {}): Task => ({
  ...DEFAULT_TASK,
  id,
  title: id,
  projectId: 'project',
  ...changes,
});

describe('copy-task', () => {
  describe('getTaskCopyFields()', () => {
    it('keeps exactly the fields that belong on a copy', () => {
      expect(Object.keys(TASK_COPY_RULES).sort()).toEqual(Object.keys(FULL_TASK).sort());
      expect(getTaskCopyFields(FULL_TASK, NOW)).toEqual({
        notes: FULL_TASK.notes,
        timeEstimate: FULL_TASK.timeEstimate,
        tagIds: ['tag'],
        attachments: FULL_TASK.attachments,
        priority: FULL_TASK.priority,
        isDone: true,
        doneOn: FULL_TASK.doneOn,
        wontDoOn: FULL_TASK.wontDoOn,
        dueDay: FULL_TASK.dueDay,
        dueWithTime: FULL_TASK.dueWithTime,
        hasPlannedTime: true,
        remindAt: FULL_TASK.remindAt,
        deadlineDay: FULL_TASK.deadlineDay,
        deadlineWithTime: FULL_TASK.deadlineWithTime,
        deadlineRemindAt: FULL_TASK.deadlineRemindAt,
        _hideSubTasksMode: FULL_TASK._hideSubTasksMode,
      });
    });

    it('leaves out reminders that would ring at once', () => {
      const fields = getTaskCopyFields(
        task('t', { remindAt: EARLIER, deadlineRemindAt: NOW, dueWithTime: EARLIER }),
        NOW,
      );
      expect('remindAt' in fields).toBe(false);
      expect('deadlineRemindAt' in fields).toBe(false);
      expect(fields.dueWithTime).toBe(EARLIER);
    });

    it('leaves out the finish times of an open task', () => {
      const fields = getTaskCopyFields({ ...FULL_TASK, isDone: false }, NOW);
      expect('doneOn' in fields).toBe(false);
      expect('wontDoOn' in fields).toBe(false);
    });

    it('names the missing day of an undated task, so it gets no default', () => {
      const fields = getTaskCopyFields(task('t', { dueDay: null }), NOW);
      expect('dueDay' in fields).toBe(true);
      expect(fields.dueDay).toBeUndefined();
    });
  });

  describe('getSubTaskCopies()', () => {
    it('points nested subtasks to the copies, also when the target comes later', () => {
      const [g, m, h] = getSubTaskCopies(
        [
          task('g', { nestedUnderId: 'm' }),
          task('m'),
          task('h', { nestedUnderId: 'elsewhere' }),
        ],
        'new-parent',
        NOW,
      );
      expect(g.additional.nestedUnderId).toBe(m.id);
      expect(g.additional.parentId).toBe('new-parent');
      expect('nestedUnderId' in m.additional).toBe(false);
      expect('nestedUnderId' in h.additional).toBe(false);
      expect(new Set([g.id, m.id, h.id, 'g', 'm', 'h']).size).toBe(6);
    });
  });

  describe('getAddSubTaskCopyActions()', () => {
    it('keeps the estimate of the copy and sets its tags afterwards', () => {
      const copy = task('copy', { tagIds: ['tag'] });
      expect(getAddSubTaskCopyActions(copy, 'parent')).toEqual([
        addSubTask({
          task: copy,
          parentId: 'parent',
          isIgnoreParentTimes: true,
          isIgnoreShortSyntax: true,
        }),
        TaskSharedActions.updateTask({
          task: { id: 'copy', changes: { tagIds: ['tag'] } },
        }),
      ]);
    });

    it('adds a subtask without tags in one action', () => {
      expect(getAddSubTaskCopyActions(task('copy'), 'parent').length).toBe(1);
    });
  });
});
