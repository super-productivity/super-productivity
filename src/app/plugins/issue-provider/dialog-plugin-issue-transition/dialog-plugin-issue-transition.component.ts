import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { MatButton } from '@angular/material/button';
import {
  MAT_DIALOG_DATA,
  MatDialogActions,
  MatDialogContent,
  MatDialogRef,
  MatDialogTitle,
} from '@angular/material/dialog';
import { MatFormField, MatLabel } from '@angular/material/form-field';
import { MatIcon } from '@angular/material/icon';
import { MatOption, MatSelect } from '@angular/material/select';
import { TranslatePipe } from '@ngx-translate/core';
import type { PluginIssueTransition } from '@super-productivity/plugin-api';
import { T } from '../../../t.const';

export interface DialogPluginIssueTransitionData {
  taskTitle: string;
  providerName: string;
  icon: string | undefined;
  /** Current status and assignee of the issue, shown for orientation */
  status: string | undefined;
  assignee: string | undefined;
  transitions: PluginIssueTransition[];
}

/** Asks which status to move a plugin issue to; closes with the chosen transition. */
@Component({
  selector: 'dialog-plugin-issue-transition',
  templateUrl: './dialog-plugin-issue-transition.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatDialogTitle,
    MatDialogContent,
    MatDialogActions,
    MatIcon,
    MatFormField,
    MatLabel,
    MatSelect,
    MatOption,
    MatButton,
    TranslatePipe,
  ],
})
export class DialogPluginIssueTransitionComponent {
  private readonly _matDialogRef =
    inject<MatDialogRef<DialogPluginIssueTransitionComponent, PluginIssueTransition>>(
      MatDialogRef,
    );
  readonly data = inject<DialogPluginIssueTransitionData>(MAT_DIALOG_DATA);
  readonly T = T;

  readonly chosenTransition = signal<PluginIssueTransition | undefined>(undefined);

  submit(): void {
    const transition = this.chosenTransition();
    if (transition) {
      this._matDialogRef.close(transition);
    }
  }

  close(): void {
    this._matDialogRef.close();
  }
}
