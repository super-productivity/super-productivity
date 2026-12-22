import { TranslateService } from '@ngx-translate/core';
import { T } from '../t.const';
import { INBOX_PROJECT } from '../features/project/project.const';
import {
  getProjectDisplayTitle,
  withProjectDisplayTitle,
} from './get-project-display-title.util';

describe('getProjectDisplayTitle', () => {
  const translateService = {
    instant: (key: string) => (key === T.G.INBOX_PROJECT_TITLE ? 'Eingang' : key),
  } as unknown as TranslateService;

  it('translates the default Inbox title', () => {
    expect(getProjectDisplayTitle(INBOX_PROJECT, translateService)).toBe('Eingang');
  });

  it('keeps an Inbox title the user chose', () => {
    expect(
      getProjectDisplayTitle({ ...INBOX_PROJECT, title: 'Later' }, translateService),
    ).toBe('Later');
  });

  it('keeps the title of another project named Inbox', () => {
    expect(getProjectDisplayTitle({ id: 'p1', title: 'Inbox' }, translateService)).toBe(
      'Inbox',
    );
  });

  it('copies a project only when its title changes', () => {
    const other = { id: 'p1', title: 'Work' };
    expect(withProjectDisplayTitle(other, translateService)).toBe(other);
    expect(withProjectDisplayTitle(INBOX_PROJECT, translateService)).toEqual({
      ...INBOX_PROJECT,
      title: 'Eingang',
    });
    expect(INBOX_PROJECT.title).toBe('Inbox');
  });
});
