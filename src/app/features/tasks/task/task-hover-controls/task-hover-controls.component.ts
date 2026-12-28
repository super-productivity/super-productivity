import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';

import { MatIcon } from '@angular/material/icon';
import { TaskWithSubTasks } from '../../task.model';
import { T } from 'src/app/t.const';
import { TaskComponent } from '../task.component';
import { TranslatePipe } from '@ngx-translate/core';
import { KeyboardConfig } from '@sp/keyboard-config';
import { ICAL_TYPE, PLAINSPACE_TYPE } from '../../../issue/issue.const';
import { MatIconButton } from '@angular/material/button';
import { GlobalConfigService } from '../../../config/global-config.service';
import { LanguageService } from '../../../../core/language/language.service';

@Component({
  selector: 'task-hover-controls',
  imports: [MatIcon, TranslatePipe, MatIconButton],
  templateUrl: './task-hover-controls.component.html',
  styleUrl: './task-hover-controls.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TaskHoverControlsComponent {
  parent = inject<TaskComponent>(TaskComponent);
  private readonly _configService = inject(GlobalConfigService);
  private readonly _languageService = inject(LanguageService);

  readonly isRTL = this._languageService.isLangRTL;

  task = input.required<TaskWithSubTasks>();
  isCurrent = input.required<boolean>();
  isSelected = input.required<boolean>();
  isShowAddToToday = input.required<boolean>();
  isShowRemoveFromToday = input.required<boolean>();

  readonly isTimeTrackingEnabled = computed(() => {
    return this._configService.appFeatures().isTimeTrackingEnabled;
  });

  T: typeof T = T;

  get kb(): KeyboardConfig {
    return this.parent.kb;
  }

  protected readonly ICAL_TYPE = ICAL_TYPE;
  protected readonly PLAINSPACE_TYPE = PLAINSPACE_TYPE;
}
