import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  computed,
  effect,
  signal,
} from '@angular/core';
import { TaskAttachment } from '../task-attachment.model';
import { TaskAttachmentService } from '../task-attachment.service';
import { MatDialog } from '@angular/material/dialog';
import { DialogEditTaskAttachmentComponent } from '../dialog-edit-attachment/dialog-edit-task-attachment.component';
import { standardListAnimation } from '../../../../ui/animations/standard-list.ani';
import { T } from '../../../../t.const';
import { SnackService } from 'src/app/core/snack/snack.service';
import { TaskAttachmentLinkDirective } from '../task-attachment-link/task-attachment-link.directive';
import { MatIcon } from '@angular/material/icon';
import { EnlargeImgDirective } from '../../../../ui/enlarge-img/enlarge-img.directive';
import { MatAnchor, MatButton, MatIconButton } from '@angular/material/button';
import { TranslatePipe } from '@ngx-translate/core';
import { ClipboardImageService } from '../../../../core/clipboard-image/clipboard-image.service';
import { isPathSafeToOpen } from '../../../../../../electron/shared-with-frontend/is-external-url-allowed';
import { Log } from '../../../../core/log';

interface ResolvedAttachment extends TaskAttachment {
  resolvedPath?: string;
  resolvedOriginalPath?: string;
  isLoading?: boolean;
}

@Component({
  selector: 'task-attachment-list',
  templateUrl: './task-attachment-list.component.html',
  styleUrls: ['./task-attachment-list.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [standardListAnimation],
  imports: [
    TaskAttachmentLinkDirective,
    MatIcon,
    EnlargeImgDirective,
    MatAnchor,
    MatButton,
    MatIconButton,
    TranslatePipe,
  ],
})
export class TaskAttachmentListComponent {
  readonly attachmentService = inject(TaskAttachmentService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _snackService = inject(SnackService);
  private readonly _clipboardImageService = inject(ClipboardImageService);

  readonly taskId = input<string>();
  readonly attachments = input<TaskAttachment[]>();
  readonly isDisableControls = input<boolean>(false);
  /** `rows`: one `icon · title` line per attachment, for list-style panels. */
  readonly layout = input<'tiles' | 'rows'>('tiles');

  private readonly _resolvedUrlsMap = signal<Map<string, string>>(new Map());
  private readonly _loadingUrls = signal<Set<string>>(new Set());

  readonly resolvedAttachments = computed(() => {
    const attachments = this.attachments();
    const urlMap = this._resolvedUrlsMap();
    const loadingUrls = this._loadingUrls();

    if (!attachments) return [];

    return attachments.map((att) => {
      const resolvedPath =
        att.path && this._isResolvableClipboardUrl(att.path)
          ? urlMap.get(att.path) || att.path
          : att.path;

      const imgPath = att.originalImgPath || att.path;
      const rawOriginalPath =
        imgPath && this._isResolvableClipboardUrl(imgPath)
          ? urlMap.get(imgPath) || imgPath
          : imgPath;
      // The <img> src auto-loads on render (no click), so a synced remote
      // file://host / UNC path would silently leak the user's NTLM hash. Drop
      // such srcs so they never reach the binding. See GHSA-hr87-735w-hfq3.
      const resolvedOriginalPath = isPathSafeToOpen(rawOriginalPath)
        ? rawOriginalPath
        : undefined;

      const isLoading =
        !!att.path &&
        this._isResolvableClipboardUrl(att.path) &&
        !urlMap.has(att.path) &&
        loadingUrls.has(att.path);

      return {
        ...att,
        resolvedPath,
        resolvedOriginalPath,
        isLoading,
      } as ResolvedAttachment;
    });
  });

  T: typeof T = T;
  isError: boolean[] = [];

  constructor() {
    // Effect to resolve URLs asynchronously when attachments change
    effect(() => {
      const attachments = this.attachments();
      if (!attachments) return;

      attachments.forEach(async (att) => {
        try {
          const urlsToResolve: string[] = [];

          if (this._isResolvableClipboardUrl(att.path)) {
            urlsToResolve.push(att.path!);
          }

          const imgPath = att.originalImgPath || att.path;
          if (
            imgPath &&
            this._isResolvableClipboardUrl(imgPath) &&
            imgPath !== att.path
          ) {
            urlsToResolve.push(imgPath);
          }

          for (const url of urlsToResolve) {
            // Mark as loading
            this._loadingUrls.update((set) => {
              const newSet = new Set(set);
              newSet.add(url);
              return newSet;
            });

            const resolved =
              await this._clipboardImageService.resolveClipboardImageUrl(url);
            if (resolved) {
              this._resolvedUrlsMap.update((map) => {
                const newMap = new Map(map);
                newMap.set(url, resolved);
                return newMap;
              });
            }

            // Remove from loading
            this._loadingUrls.update((set) => {
              const newSet = new Set(set);
              newSet.delete(url);
              return newSet;
            });
          }
        } catch (error) {
          Log.err('Error resolving clipboard image:', error);
        }
      });
    });
  }

  private _isResolvableClipboardUrl(url: string | undefined): boolean {
    if (!url) return false;
    return this._clipboardImageService.isResolvableClipboardImageUrl(url);
  }

  openEditDialog(attachment?: TaskAttachment): void {
    if (!this.taskId()) {
      throw new Error('No task id given');
    }

    this._matDialog
      .open(DialogEditTaskAttachmentComponent, {
        restoreFocus: true,
        data: {
          attachment,
        },
      })
      .afterClosed()
      .subscribe((attachmentIN) => {
        const taskId = this.taskId();
        if (!taskId) {
          throw new Error('No taskId');
        }
        if (attachmentIN) {
          if (attachmentIN.id) {
            this.attachmentService.updateAttachment(
              taskId,
              attachmentIN.id,
              attachmentIN,
            );
          } else {
            this.attachmentService.addAttachment(taskId, attachmentIN);
          }
        }
      });
  }

  async copy(attachment?: TaskAttachment): Promise<void> {
    if (!attachment || !attachment.path) return;

    try {
      // Try modern clipboard API first (works in most browsers with user gesture)
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(attachment.path);
        this._snackService.open(T.GLOBAL_SNACK.COPY_TO_CLIPPBOARD);
      } else {
        // Fallback for older browsers or when clipboard API is not available
        this._copyWithFallback(attachment.path);
      }
    } catch (error) {
      Log.warn('Clipboard write failed, trying fallback method:', error);
      // Try fallback method if modern API fails
      this._copyWithFallback(attachment.path);
    }
  }

  private _copyWithFallback(text: string): void {
    // Create a temporary textarea element
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';

    document.body.appendChild(textarea);
    textarea.select();

    try {
      const successful = document.execCommand('copy');
      if (successful) {
        this._snackService.open(T.GLOBAL_SNACK.COPY_TO_CLIPPBOARD);
      } else {
        this._snackService.open({
          msg: 'Failed to copy to clipboard. Please copy manually.',
          type: 'ERROR',
        });
      }
    } catch (error) {
      Log.err('Fallback copy failed:', error);
      this._snackService.open({
        msg: 'Failed to copy to clipboard. Please copy manually.',
        type: 'ERROR',
      });
    } finally {
      document.body.removeChild(textarea);
    }
  }

  remove(id: string): void {
    const taskId = this.taskId();
    if (!taskId) {
      throw new Error('No taskId');
    }
    this.attachmentService.deleteAttachment(taskId, id);
  }

  trackByFn(i: number, attachment: TaskAttachment): string | number | null {
    return attachment ? attachment.id : i;
  }
}
