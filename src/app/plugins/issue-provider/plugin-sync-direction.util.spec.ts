import { getSyncDirectionMapping } from './plugin-sync-direction.util';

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
