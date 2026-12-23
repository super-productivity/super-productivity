import { getSyncDirectionMapping, isPushableMapping } from './plugin-sync-direction.util';

describe('isPushableMapping', () => {
  it('is false only for a pull-only mapping without direct-edit push', () => {
    const date = { taskField: 'dueDay', issueField: 'dtstart' };
    expect(isPushableMapping(date)).toBeTrue();
    expect(isPushableMapping({ ...date, isPullOnly: true })).toBeFalse();
    expect(
      isPushableMapping({ ...date, isPullOnly: true, isDirectEditPush: true }),
    ).toBeTrue();
  });
});

describe('getSyncDirectionMapping', () => {
  const time = { taskField: 'dueWithTime', issueField: 'dtstart', isPullOnly: true };
  const day = { taskField: 'dueDay', issueField: 'dtstart', isPullOnly: true };
  const deadline = { taskField: 'deadlineDay', issueField: 'due', isPullOnly: true };
  const title = { taskField: 'title', issueField: 'summary' };
  const otherTitle = { taskField: 'notes', issueField: 'summary' };
  const mappings = [title, otherTitle, time, day, deadline];

  it('lets the first pull-only mapping of an issue field decide for the others', () => {
    expect(getSyncDirectionMapping(time, mappings)).toBe(time);
    expect(getSyncDirectionMapping(day, mappings)).toBe(time);
    expect(getSyncDirectionMapping(deadline, mappings)).toBe(deadline);
  });

  it('keeps every other mapping on its own direction', () => {
    expect(getSyncDirectionMapping(title, mappings)).toBe(title);
    expect(getSyncDirectionMapping(otherTitle, mappings)).toBe(otherTitle);
  });
});
