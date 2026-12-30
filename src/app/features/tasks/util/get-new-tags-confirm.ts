import { T } from '../../../t.const';

/**
 * Confirm-dialog data for the new tags that a task's text names. Enter creates
 * them: they were typed on purpose (#5180).
 */
export const getNewTagsConfirmData = (
  titles: string[],
): {
  okTxt: string;
  message: string;
  isFocusConfirm: boolean;
  translateParams: { tagsTxt: string };
} => {
  const isSeveral = titles.length > 1;
  return {
    okTxt: isSeveral
      ? T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAGS.OK
      : T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAG.OK,
    message: isSeveral
      ? T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAGS.MSG
      : T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAG.MSG,
    isFocusConfirm: true,
    translateParams: { tagsTxt: `<strong>${titles.join(', ')}</strong>` },
  };
};
