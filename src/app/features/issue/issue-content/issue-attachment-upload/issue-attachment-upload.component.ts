import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { MatButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatProgressBar } from '@angular/material/progress-bar';
import { TranslatePipe } from '@ngx-translate/core';
import { SnackService } from '../../../../core/snack/snack.service';
import { PluginIssueProviderAdapterService } from '../../../../plugins/issue-provider/plugin-issue-provider-adapter.service';
import { PluginIssueProviderRegistryService } from '../../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { T } from '../../../../t.const';
import { getErrorTxt } from '../../../../util/get-error-text';
import { TaskWithSubTasks } from '../../../tasks/task.model';
import { IssueData } from '../../issue.model';

/** Upload button for plugin issue providers that implement `uploadAttachment`. */
@Component({
  selector: 'issue-attachment-upload',
  templateUrl: './issue-attachment-upload.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MatButton, MatIcon, MatProgressBar, TranslatePipe],
})
export class IssueAttachmentUploadComponent {
  private readonly _adapter = inject(PluginIssueProviderAdapterService);
  private readonly _registry = inject(PluginIssueProviderRegistryService);
  private readonly _snackService = inject(SnackService);
  protected readonly T = T;

  readonly task = input.required<TaskWithSubTasks>();
  /** The issue as reloaded after an upload, so the panel shows the new attachment */
  readonly issueReloaded = output<IssueData>();

  protected readonly isUploading = signal(false);

  async onFileSelected(event: Event): Promise<void> {
    const fileInput = event.target as HTMLInputElement;
    const file = fileInput.files?.[0];
    const { issueId, issueProviderId, issueType } = this.task();
    if (!file || !issueId || !issueProviderId || this.isUploading()) {
      return;
    }
    this.isUploading.set(true);
    try {
      await this._adapter.uploadAttachment(issueProviderId, issueId, file);
      const issue = await this._adapter.getById(issueId, issueProviderId);
      if (issue) {
        this.issueReloaded.emit(issue);
      }
    } catch (e) {
      this._snackService.open({
        type: 'ERROR',
        msg: T.F.ISSUE.S.ERR_GENERIC,
        translateParams: {
          issueProviderName: this._registry.getHumanReadableName(issueType || ''),
          errTxt: getErrorTxt(e),
        },
      });
    } finally {
      // allows picking the same file again
      fileInput.value = '';
      this.isUploading.set(false);
    }
  }
}
