import { computed, inject, Injectable, signal } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { Log } from '../../../core/log';
import { ClipboardImageService } from '../../../core/clipboard-image/clipboard-image.service';
import { SnackService } from '../../../core/snack/snack.service';
import { T } from '../../../t.const';
import { TaskAttachment } from '../task-attachment/task-attachment.model';
import { clipboardHasText } from '../../../util/clipboard-has-text';

export interface DraftTaskImage {
  id: string;
  title: string;
  path?: string;
  preview?: string;
  isLoading: boolean;
}

/** Shared in memory so closing and reopening the Add Task Bar preserves its image draft. */
@Injectable({ providedIn: 'root' })
export class AddTaskBarImagesService {
  private readonly _clipboard = inject(ClipboardImageService);
  private readonly _snack = inject(SnackService);
  private readonly _translate = inject(TranslateService);
  private readonly _images = signal<DraftTaskImage[]>([]);
  readonly images = this._images.asReadonly();
  readonly isLoading = computed(() => this.images().some((image) => image.isLoading));

  paste(event: ClipboardEvent): boolean {
    const data = event.clipboardData;
    // Preserve text paste from apps that put both text and a screenshot on the clipboard.
    if (!data || clipboardHasText(data)) return false;
    const files = Array.from(data.files).filter((file) => file.type.startsWith('image/'));
    if (!files.length) {
      for (const item of Array.from(data.items)) {
        if (!item.type.startsWith('image/')) continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
    if (!files.length) return false;
    event.preventDefault();
    for (const file of files) {
      const image: DraftTaskImage = {
        // Doubles as the storage id, so discard() can delete the saved file.
        id: this._clipboard.generateImageId(),
        title: this._translate.instant(T.F.TASK.ADDITIONAL_INFO.PASTED_IMAGE_TITLE),
        isLoading: true,
      };
      this._images.update((images) => [...images, image]);
      void this._save(file, image.id);
    }
    return true;
  }

  /** Drops an image from the draft; its stored file stays (e.g. now a task attachment). */
  remove(id: string): void {
    this._images.update((images) => images.filter((image) => image.id !== id));
  }

  /** Drops an image the user no longer wants and deletes its stored file. */
  discard(id: string): void {
    const image = this.images().find((draft) => draft.id === id);
    this.remove(id);
    // Still saving: _save deletes it once the write lands.
    if (image?.path) void this._delete(id);
  }

  clear(): void {
    this._images.set([]);
  }

  attachments(): TaskAttachment[] {
    return this.images().flatMap((image) =>
      image.path
        ? [{ id: image.id, type: 'IMG' as const, path: image.path, title: image.title }]
        : [],
    );
  }

  private async _save(file: File, id: string): Promise<void> {
    try {
      const path = await this._clipboard.saveImage(file, id);
      if (!path) {
        this.remove(id);
        return;
      }
      const preview = (await this._clipboard.resolveClipboardImageUrl(path)) ?? path;
      if (!this.images().some((image) => image.id === id)) {
        // Discarded while saving; nothing references the file.
        void this._delete(id);
        return;
      }
      this._images.update((images) =>
        images.map((image) =>
          image.id === id ? { ...image, path, preview, isLoading: false } : image,
        ),
      );
    } catch (error) {
      Log.err('Failed to save draft clipboard image', error);
      this.remove(id);
      // ClipboardImageService already reports this failure with a specific snack.
      if (!(error instanceof Error && error.message === 'Storage quota exceeded')) {
        this._snack.open({ type: 'ERROR', msg: T.F.CLIPBOARD_IMAGE.PASTE_ERROR });
      }
    }
  }

  private async _delete(id: string): Promise<void> {
    try {
      await this._clipboard.deleteImage(id);
    } catch (error) {
      // Leftovers stay listed in the clipboard images settings for manual removal.
      Log.err('Failed to delete discarded draft image', error);
    }
  }
}
