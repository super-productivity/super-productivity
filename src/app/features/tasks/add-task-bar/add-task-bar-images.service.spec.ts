import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { Log } from '../../../core/log';
import { TestBed } from '@angular/core/testing';
import { ClipboardImageService } from '../../../core/clipboard-image/clipboard-image.service';
import { SnackService } from '../../../core/snack/snack.service';
import { AddTaskBarImagesService } from './add-task-bar-images.service';

describe('AddTaskBarImagesService', () => {
  let service: AddTaskBarImagesService;
  let clipboard: jasmine.SpyObj<ClipboardImageService>;
  let snack: jasmine.SpyObj<SnackService>;

  const paste = (names: string[], text = ''): ClipboardEvent => {
    const data = new DataTransfer();
    names.forEach((name) =>
      data.items.add(new File(['image'], name, { type: 'image/png' })),
    );
    if (text) data.setData('text/plain', text);
    return new ClipboardEvent('paste', { clipboardData: data, cancelable: true });
  };
  const settled = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    clipboard = jasmine.createSpyObj('ClipboardImageService', [
      'saveImage',
      'resolveClipboardImageUrl',
      'deleteImage',
      'generateImageId',
    ]);
    clipboard.deleteImage.and.resolveTo(true);
    let imageCount = 0;
    clipboard.generateImageId.and.callFake(() => `clip-${++imageCount}`);
    clipboard.saveImage.and.callFake(
      async (file: Blob) => `indexeddb://${(file as File).name}`,
    );
    clipboard.resolveClipboardImageUrl.and.callFake(
      async (path: string) => `blob:${path}`,
    );
    snack = jasmine.createSpyObj('SnackService', ['open']);
    TestBed.configureTestingModule({
      imports: [],
      providers: [
        provideTranslateService(),
        { provide: ClipboardImageService, useValue: clipboard },
        { provide: SnackService, useValue: snack },
      ],
    });
    TestBed.inject(TranslateService).setTranslation('en', {});
    spyOn(TestBed.inject(TranslateService), 'instant').and.returnValue('Pasted image');
    spyOn(Log, 'err');
    service = TestBed.inject(AddTaskBarImagesService);
  });

  it('appends multiple pastes in order and keeps resolved URLs out of saved attachments', async () => {
    const event = paste(['one.png', 'two.png']);
    expect(service.paste(event)).toBeTrue();
    expect(event.defaultPrevented).toBeTrue();
    expect(service.isLoading()).toBeTrue();
    service.paste(paste(['three.png']));
    await settled();
    expect(service.isLoading()).toBeFalse();
    expect(service.attachments().map((image) => image.path)).toEqual([
      'indexeddb://one.png',
      'indexeddb://two.png',
      'indexeddb://three.png',
    ]);
    service.remove(service.images()[1].id);
    expect(service.attachments().length).toBe(2);
    expect(TestBed.inject(AddTaskBarImagesService).images().length).toBe(2);
    service.clear();
    expect(service.attachments()).toEqual([]);
  });

  it('leaves plain and mixed text/image paste alone', () => {
    const event = paste(['one.png'], 'copied text');
    expect(service.paste(event)).toBeFalse();
    expect(service.paste(paste([], 'text'))).toBeFalse();
    expect(event.defaultPrevented).toBeFalse();
    expect(clipboard.saveImage).not.toHaveBeenCalled();
  });

  it('does not restore images removed while saving', async () => {
    let finish!: (path: string) => void;
    clipboard.saveImage.and.returnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    service.paste(paste(['one.png']));
    service.remove(service.images()[0].id);
    finish('indexeddb://one.png');
    await settled();
    expect(service.images()).toEqual([]);
  });

  it('deletes the stored image when the user discards a saved draft image', async () => {
    service.paste(paste(['one.png']));
    await settled();
    const { id } = service.images()[0];
    expect(id).toBe('clip-1');
    expect(clipboard.saveImage).toHaveBeenCalledWith(jasmine.any(File), 'clip-1');

    service.discard(id);
    await settled();

    expect(service.images()).toEqual([]);
    expect(clipboard.deleteImage).toHaveBeenCalledOnceWith(id);
  });

  it('deletes an image discarded while it was still saving', async () => {
    let finish!: (path: string) => void;
    clipboard.saveImage.and.returnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    service.paste(paste(['one.png']));
    const { id } = service.images()[0];
    service.discard(id);
    expect(clipboard.deleteImage).not.toHaveBeenCalled();

    finish('indexeddb://one.png');
    await settled();

    expect(service.images()).toEqual([]);
    expect(clipboard.deleteImage).toHaveBeenCalledOnceWith(id);
  });

  it('keeps the stored image of a submitted draft image', async () => {
    service.paste(paste(['one.png']));
    await settled();

    service.remove(service.images()[0].id);
    await settled();

    expect(clipboard.deleteImage).not.toHaveBeenCalled();
  });

  it('uses the resolved preview for an attachment saved in a custom folder', async () => {
    const path = 'file:///home/u/Pictures/sp/image.png';
    clipboard.saveImage.and.resolveTo(path);
    clipboard.resolveClipboardImageUrl.and.resolveTo('blob:custom-image');
    service.paste(paste(['one.png']));
    await settled();
    expect(service.images()[0]).toEqual(
      jasmine.objectContaining({
        path,
        preview: 'blob:custom-image',
        isLoading: false,
        title: 'Pasted image',
      }),
    );
    expect(service.attachments()[0].path).toBe(path);
    expect(snack.open).not.toHaveBeenCalled();
  });

  it('keeps a saved attachment when its preview URL cannot be resolved', async () => {
    const path = 'file:///home/u/Pictures/sp/clip-image.png';
    clipboard.saveImage.and.resolveTo(path);
    clipboard.resolveClipboardImageUrl.and.resolveTo(null);

    service.paste(paste(['one.png']));
    await settled();

    expect(service.images()[0]).toEqual(
      jasmine.objectContaining({ path, preview: path, isLoading: false }),
    );
    expect(service.attachments()[0].path).toBe(path);
    expect(snack.open).not.toHaveBeenCalled();
  });

  it('preserves the quota error already reported by the clipboard service', async () => {
    const error = new Error('Storage quota exceeded');
    clipboard.saveImage.and.rejectWith(error);
    service.paste(paste(['one.png']));
    await settled();
    expect(service.images()).toEqual([]);
    expect(service.isLoading()).toBeFalse();
    expect(snack.open).not.toHaveBeenCalled();
    expect(Log.err).toHaveBeenCalledWith('Failed to save draft clipboard image', error);
  });

  it('reports failure and allows another paste', async () => {
    clipboard.saveImage.and.rejectWith(new Error('storage failed'));
    service.paste(paste(['one.png']));
    await settled();
    expect(service.images()).toEqual([]);
    expect(service.isLoading()).toBeFalse();
    expect(snack.open).toHaveBeenCalledWith({
      type: 'ERROR',
      msg: T.F.CLIPBOARD_IMAGE.PASTE_ERROR,
    });
  });
});
