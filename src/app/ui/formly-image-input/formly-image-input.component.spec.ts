import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';
import { FormlyModule } from '@ngx-formly/core';
import { provideTranslateService } from '@ngx-translate/core';
import { MatDialog } from '@angular/material/dialog';
import { UnsplashService } from '../../core/unsplash/unsplash.service';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { FormlyImageInputComponent } from './formly-image-input.component';

describe('FormlyImageInputComponent', () => {
  let fixture: ComponentFixture<FormlyImageInputComponent>;
  let component: FormlyImageInputComponent;
  let formControl: FormControl<string | null>;
  let snackService: jasmine.SpyObj<SnackService>;

  beforeEach(async () => {
    snackService = jasmine.createSpyObj<SnackService>('SnackService', ['open']);
    const matDialogMock = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    const unsplashServiceMock = jasmine.createSpyObj<UnsplashService>('UnsplashService', [
      'isAvailable',
    ]);
    unsplashServiceMock.isAvailable.and.returnValue(false);

    await TestBed.configureTestingModule({
      imports: [FormlyImageInputComponent, FormlyModule.forRoot()],
      providers: [
        provideTranslateService(),
        { provide: SnackService, useValue: snackService },
        { provide: MatDialog, useValue: matDialogMock },
        { provide: UnsplashService, useValue: unsplashServiceMock },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FormlyImageInputComponent);
    component = fixture.componentInstance;
    formControl = new FormControl<string | null>(null);
    Object.defineProperty(component, 'formControl', {
      get: () => formControl,
      configurable: true,
    });
    component.field = { props: {}, templateOptions: {} } as any;
    fixture.detectChanges();
  });

  const createEvent = (file?: File): Event => {
    return {
      target: {
        files: file ? [file] : [],
        value: 'some-value',
      },
    } as unknown as Event;
  };

  it('keeps an upload on this device and stores its image:<id> reference', async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const png = await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/png'));
    const file = new File([png], 'photo.png', { type: 'image/png' });

    await component.onFileSelected(createEvent(file));

    expect(formControl.value).toMatch(/^image:.+/);
    expect(snackService.open).not.toHaveBeenCalled();
  });

  it('handles cancel path without reading file', async () => {
    const setValueSpy = spyOn(formControl, 'setValue').and.callThrough();
    const event = createEvent(undefined);

    await component.onFileSelected(event);

    expect((event.target as HTMLInputElement).value).toBe('');
    expect(setValueSpy).not.toHaveBeenCalled();
    expect(snackService.open).not.toHaveBeenCalled();
  });

  it('shows a snack and keeps the value when the file is not an image', async () => {
    formControl.setValue('https://example.com/old.jpg');
    const file = new File(['bad'], 'bad.png', { type: 'image/png' });

    await component.onFileSelected(createEvent(file));

    expect(formControl.value).toBe('https://example.com/old.jpg');
    expect(snackService.open).toHaveBeenCalledWith({
      msg: T.F.PROJECT.FORM_THEME.S_BACKGROUND_IMAGE_READ_ERROR,
      type: 'ERROR',
    });
  });

  it('triggers the atomic pick+import IPC and stores image:<id>', async () => {
    (component as any).IS_ELECTRON = true;

    const imagePickAndImport = jasmine
      .createSpy('imagePickAndImport')
      .and.resolveTo({ id: 'a'.repeat(32), mimeType: 'image/png' });

    (window as any).ea = { imagePickAndImport };

    const setValueSpy = spyOn(formControl, 'setValue').and.callThrough();

    await component.openFileExplorer();

    expect(imagePickAndImport).toHaveBeenCalledWith();
    expect(setValueSpy).toHaveBeenCalledWith(`image:${'a'.repeat(32)}`);
  });

  it('does not pass the previous image id before the form save is durable', async () => {
    (component as any).IS_ELECTRON = true;
    formControl.setValue(`image:${'b'.repeat(32)}`);

    const imagePickAndImport = jasmine
      .createSpy('imagePickAndImport')
      .and.resolveTo({ id: 'c'.repeat(32), mimeType: 'image/png' });
    (window as any).ea = { imagePickAndImport };

    await component.openFileExplorer();

    expect(imagePickAndImport).toHaveBeenCalledWith();
  });

  it('shows a snack on validation failure (Error return) but not on cancel (null)', async () => {
    (component as any).IS_ELECTRON = true;
    const setValueSpy = spyOn(formControl, 'setValue').and.callThrough();

    // Cancel: returns null, no snack, no setValue.
    (window as any).ea = {
      imagePickAndImport: jasmine.createSpy('imagePickAndImport').and.resolveTo(null),
    };
    await component.openFileExplorer();
    expect(setValueSpy).not.toHaveBeenCalled();
    expect(snackService.open).not.toHaveBeenCalled();

    // Failure: IPC returns an Error (parity with FS handlers' contract).
    (window as any).ea = {
      imagePickAndImport: jasmine
        .createSpy('imagePickAndImport')
        .and.resolveTo(new Error('Selected image could not be imported')),
    };
    await component.openFileExplorer();
    expect(setValueSpy).not.toHaveBeenCalled();
    expect(snackService.open).toHaveBeenCalledWith({
      msg: T.F.PROJECT.FORM_THEME.S_BACKGROUND_IMAGE_READ_ERROR,
      type: 'ERROR',
    });
  });

  it('blocks a second concurrent click while a pick is in flight', async () => {
    (component as any).IS_ELECTRON = true;
    let resolveFirst!: (v: { id: string; mimeType: string }) => void;
    const imagePickAndImport = jasmine.createSpy('imagePickAndImport').and.callFake(
      () =>
        new Promise<{ id: string; mimeType: string }>((r) => {
          resolveFirst = r;
        }),
    );
    (window as any).ea = { imagePickAndImport };

    const firstClick = component.openFileExplorer();
    // Second click while the first is awaiting must be a no-op so the form
    // does not queue multiple imports and orphan all but the last selected one.
    await component.openFileExplorer();
    expect(imagePickAndImport).toHaveBeenCalledTimes(1);
    expect(component.isPickerBusy()).toBe(true);

    resolveFirst({ id: 'd'.repeat(32), mimeType: 'image/png' });
    await firstClick;
    expect(component.isPickerBusy()).toBe(false);
  });
});
