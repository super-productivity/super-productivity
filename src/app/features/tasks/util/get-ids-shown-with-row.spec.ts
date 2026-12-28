import { getIdsShownWithRow } from './get-ids-shown-with-row';

describe('getIdsShownWithRow()', () => {
  // The work context holds A, IN_SECTION, B, HIDDEN and C, in this order.
  const IDS = ['A', 'IN_SECTION', 'B', 'HIDDEN', 'C'];
  let page: HTMLElement;

  const row = (id: string): HTMLElement => page.querySelector<HTMLElement>(`#t-${id}`)!;

  beforeEach(() => {
    page = document.createElement('div');
    page.innerHTML = `
      <task-list>
        <task id="t-A"><task-list><task id="t-SUB"></task></task-list></task>
        <task id="t-C"></task>
        <task id="t-B"></task>
      </task-list>
      <task-list><task id="t-IN_SECTION"></task></task-list>
      <task-list><task id="t-DONE"></task></task-list>
      <task id="t-ALONE"></task>`;
  });

  it('leaves out what the list of the row does not show, in the given order', () => {
    expect(getIdsShownWithRow(IDS, row('A'))).toEqual(['A', 'B', 'C']);
    expect(getIdsShownWithRow(IDS, row('IN_SECTION'))).toEqual(['IN_SECTION']);
  });

  it('does not count a subtask that shows below its parent', () => {
    expect(getIdsShownWithRow([...IDS, 'SUB'], row('A'))).toEqual(['A', 'B', 'C']);
  });

  it('keeps all ids for a list that shows none of them', () => {
    expect(getIdsShownWithRow(IDS, row('DONE'))).toEqual(IDS);
    expect(getIdsShownWithRow(IDS, row('ALONE'))).toEqual(IDS);
  });
});
