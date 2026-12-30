import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { of } from 'rxjs';
import { BackgroundImageSourceService } from './background-image-source.service';
import { UnsplashService } from '../unsplash/unsplash.service';
import { SnackService } from '../snack/snack.service';
import { T } from '../../t.const';

describe('BackgroundImageSourceService', () => {
  let service: BackgroundImageSourceService;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let unsplash: jasmine.SpyObj<UnsplashService>;
  let snack: jasmine.SpyObj<SnackService>;

  const pngFile = async (): Promise<File> => {
    const canvas = document.createElement('canvas');
    canvas.width = 4;
    canvas.height = 4;
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!), 'image/png'),
    );
    return new File([blob], 'a.png', { type: 'image/png' });
  };

  beforeEach(() => {
    matDialog = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    unsplash = jasmine.createSpyObj<UnsplashService>('UnsplashService', ['isAvailable']);
    unsplash.isAvailable.and.returnValue(true);
    snack = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    TestBed.configureTestingModule({
      providers: [
        { provide: MatDialog, useValue: matDialog },
        { provide: UnsplashService, useValue: unsplash },
        { provide: SnackService, useValue: snack },
      ],
    });
    service = TestBed.inject(BackgroundImageSourceService);
  });

  describe('importFile()', () => {
    it('should keep an image on this device and return its reference', async () => {
      const ref = await service.importFile(await pngFile());

      expect(ref).toMatch(/^image:.+/);
      expect(service.isPickerBusy()).toBe(false);
    });

    it('should show an error and return null for a file that is not an image', async () => {
      const ref = await service.importFile(
        new File(['x'], 'a.txt', { type: 'text/plain' }),
      );

      expect(ref).toBeNull();
      expect(snack.open).toHaveBeenCalledWith(
        jasmine.objectContaining({
          msg: T.F.PROJECT.FORM_THEME.S_BACKGROUND_IMAGE_READ_ERROR,
        }),
      );
      expect(service.isPickerBusy()).toBe(false);
    });
  });

  describe('pickFromUnsplash()', () => {
    const pick = (result: unknown): Promise<string | null> => {
      matDialog.open.and.returnValue({ afterClosed: () => of(result) } as never);
      return service.pickFromUnsplash();
    };

    it('should return the photo url for both result shapes', async () => {
      expect(await pick({ url: 'https://example.com/a.jpg' })).toBe(
        'https://example.com/a.jpg',
      );
      expect(await pick('https://example.com/b.jpg')).toBe('https://example.com/b.jpg');
    });

    it('should return null when the picker is closed without a photo', async () => {
      expect(await pick(undefined)).toBeNull();
    });

    it('should not open the picker without an Unsplash key', async () => {
      unsplash.isAvailable.and.returnValue(false);

      expect(await service.pickFromUnsplash()).toBeNull();
      expect(matDialog.open).not.toHaveBeenCalled();
    });
  });

  describe('pickFromComputer()', () => {
    let originalEa: unknown;
    const stubPick = (result: unknown): void => {
      (window as unknown as { ea: unknown }).ea = {
        imagePickAndImport: () => Promise.resolve(result),
      };
    };

    beforeEach(() => {
      originalEa = (window as unknown as { ea: unknown }).ea;
    });
    afterEach(() => {
      (window as unknown as { ea: unknown }).ea = originalEa;
    });

    it('should return a reference to the imported image', async () => {
      stubPick({ id: 'abc' });

      expect(await service.pickFromComputer()).toBe('image:abc');
    });

    it('should show an error when the import is rejected', async () => {
      stubPick(new Error('too large'));

      expect(await service.pickFromComputer()).toBeNull();
      expect(snack.open).toHaveBeenCalled();
    });

    it('should return null when the dialog is cancelled', async () => {
      stubPick(null);

      expect(await service.pickFromComputer()).toBeNull();
      expect(snack.open).not.toHaveBeenCalled();
    });
  });
});
