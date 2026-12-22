import { TranslateService } from '@ngx-translate/core';
import { T } from '../../t.const';
import { INBOX_PROJECT } from './project.const';

interface TitledProject {
  id: string;
  title: string;
}

/**
 * The Inbox is stored with an English title that syncs between devices, so it is
 * translated only when shown. A title the user chose is kept.
 */
export const getProjectDisplayTitle = (
  { id, title }: TitledProject,
  translateService: TranslateService,
): string =>
  id === INBOX_PROJECT.id && title === INBOX_PROJECT.title
    ? translateService.instant(T.G.INBOX_PROJECT_TITLE)
    : title;

/** For code that hands a whole project on to something that shows its title. */
export const withProjectDisplayTitle = <P extends TitledProject>(
  project: P,
  translateService: TranslateService,
): P => {
  const title = getProjectDisplayTitle(project, translateService);
  return title === project.title ? project : { ...project, title };
};
