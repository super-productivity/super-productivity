import { LossNote } from './build-lossy-notes';
import { fillLossNoteList } from './loss-note-list';

const notes = (attachmentCount: number): LossNote[] => [
  {
    key: 'LOSS.ATTACHMENTS',
    params: { count: attachmentCount },
    details: [{ key: 'LOSS.DETAIL_LIST', params: { list: 'Groceries' } }],
  },
  {
    key: 'LOSS.REMINDERS',
    params: { count: 1 },
    details: [{ key: 'LOSS.DETAIL_LIST', params: { list: 'Work' } }],
  },
  { key: 'LOSS.ALWAYS' },
];

const allDetails = (list: HTMLUListElement): HTMLDetailsElement[] =>
  Array.from(list.querySelectorAll('details'));

describe('fillLossNoteList', () => {
  it('folds the affected items of each note away below it', () => {
    const list = document.createElement('ul');

    fillLossNoteList(list, notes(2));

    expect(allDetails(list).map((details) => details.open)).toEqual([false, false]);
    expect(list.querySelector('summary')?.textContent).toContain('2');
    expect(list.querySelector('details li')?.textContent).toBe('Groceries');
    // a note without items is a plain line
    expect(list.children[2].querySelector('details')).toBeNull();
  });

  it('keeps an opened note open when the list is filled again', () => {
    const list = document.createElement('ul');
    fillLossNoteList(list, notes(2));
    allDetails(list)[0].open = true;

    // unticking a list changes the counts and rebuilds every note
    fillLossNoteList(list, notes(1));

    expect(allDetails(list).map((details) => details.open)).toEqual([true, false]);
    expect(list.querySelector('summary')?.textContent).toContain('1');
  });

  it('folds a note that comes back after leaving the list', () => {
    const list = document.createElement('ul');
    fillLossNoteList(list, notes(2));
    allDetails(list)[0].open = true;

    fillLossNoteList(list, notes(2).slice(1));
    expect(allDetails(list).map((details) => details.open)).toEqual([false]);

    fillLossNoteList(list, notes(2));
    expect(allDetails(list).map((details) => details.open)).toEqual([false, false]);
  });
});
