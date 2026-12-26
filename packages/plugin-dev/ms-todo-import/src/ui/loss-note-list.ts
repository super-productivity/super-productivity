import { LossNote } from './build-lossy-notes';
import { t } from './i18n';

/** A loss note, with the lists and tasks it affects folded away below it. */
const lossNoteItem = (note: LossNote, openKeys: ReadonlySet<string>): HTMLLIElement => {
  const item = document.createElement('li');
  const text = t(note.key, note.params);
  if (!note.details?.length) {
    item.textContent = text;
    return item;
  }
  const details = document.createElement('details');
  // a note's key appears once per list, so it names the note across refills
  details.dataset.key = note.key;
  details.open = openKeys.has(note.key);
  const summary = document.createElement('summary');
  summary.textContent = text;
  const detailList = document.createElement('ul');
  detailList.append(...note.details.map((detail) => lossNoteItem(detail, openKeys)));
  details.append(summary, detailList);
  item.append(details);
  return item;
};

/**
 * Fills `list` with the loss notes. Notes the user opened stay open: the
 * preview refills the list on every list checkbox change.
 */
export const fillLossNoteList = (list: HTMLUListElement, notes: LossNote[]): void => {
  const openKeys = new Set(
    Array.from(
      list.querySelectorAll<HTMLDetailsElement>('details[open]'),
      (details) => details.dataset.key ?? '',
    ),
  );
  list.replaceChildren(...notes.map((note) => lossNoteItem(note, openKeys)));
};
