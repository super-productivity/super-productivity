import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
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
import { IssueService } from '../../issue.service';

const toUploadKey = (issueProviderId: string, issueId: string): string =>
  `${issueProviderId}\n${issueId}`;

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
  private readonly _issueService = inject(IssueService);
  private readonly _snackService = inject(SnackService);
  protected readonly T = T;

  readonly task = input.required<TaskWithSubTasks>();

  // Keyed by issue: the task detail panel reuses this component when another
  // task is selected, so an upload still running must not show (or block) there.
  private readonly _uploadingKeys = signal<ReadonlySet<string>>(new Set());
  protected readonly isUploading = computed(() => {
    const { issueId, issueProviderId } = this.task();
    return (
      !!issueId &&
      !!issueProviderId &&
      this._uploadingKeys().has(toUploadKey(issueProviderId, issueId))
    );
  });

  async onFileSelected(event: Event): Promise<void> {
    const fileInput = event.target as HTMLInputElement;
    const file = fileInput.files?.[0];
    // allows picking the same file again
    fileInput.value = '';
    const { issueId, issueProviderId, issueType } = this.task();
    if (!file || !issueId || !issueProviderId || this.isUploading()) {
      return;
    }
    const key = toUploadKey(issueProviderId, issueId);
    this._setUploading(key, true);
    try {
      await this._adapter.uploadAttachment(issueProviderId, issueId, file);
      const issue = await this._adapter.getById(issueId, issueProviderId);
      if (issue) {
        // goes only to views of this issue, whichever task is selected by now
        this._issueService.emitIssueRefresh(issueProviderId, issueId, issue);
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
      this._setUploading(key, false);
    }
  }

  private _setUploading(key: string, isUploading: boolean): void {
    this._uploadingKeys.update((keys) => {
      const next = new Set(keys);
      if (isUploading) {
        next.add(key);
      } else {
        next.delete(key);
      }
      return next;
    });
  }
}
