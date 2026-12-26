import { getNewTagsConfirmData } from './get-new-tags-confirm';
import { T } from '../../../t.const';

describe('getNewTagsConfirmData', () => {
  it('asks for one tag and lets Enter create it', () => {
    expect(getNewTagsConfirmData(['family'])).toEqual({
      okTxt: T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAG.OK,
      message: T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAG.MSG,
      isFocusConfirm: true,
      translateParams: { tagsTxt: '<strong>family</strong>' },
    });
  });

  it('asks for several tags at once', () => {
    expect(getNewTagsConfirmData(['family', 'phone'])).toEqual({
      okTxt: T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAGS.OK,
      message: T.F.TASK.D_CONFIRM_SHORT_SYNTAX_NEW_TAGS.MSG,
      isFocusConfirm: true,
      translateParams: { tagsTxt: '<strong>family, phone</strong>' },
    });
  });
});
