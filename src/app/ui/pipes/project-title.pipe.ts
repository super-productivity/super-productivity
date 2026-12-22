import { inject, Pipe, PipeTransform } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { getProjectDisplayTitle } from '../../features/project/get-project-display-title.util';

/** Shows a project's title, with the default Inbox title translated. */
@Pipe({ name: 'projectTitle' })
export class ProjectTitlePipe implements PipeTransform {
  private readonly _translateService = inject(TranslateService);

  transform(project: { id: string; title: string }): string {
    return getProjectDisplayTitle(project, this._translateService);
  }
}
