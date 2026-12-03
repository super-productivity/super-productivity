import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { MatCheckbox } from '@angular/material/checkbox';
import { FormlyModule } from '@ngx-formly/core';
import { TranslateModule } from '@ngx-translate/core';
import { UpdateCheckService } from '../../core/update-check/update-check.service';
import { SnackService } from '../../core/snack/snack.service';
import { EMPTY_DESKTOP_UPDATE_STATE } from '../../../../electron/shared-with-frontend/desktop-update.model';
import { FormlyDesktopUpdateSettingsComponent } from './formly-desktop-update-settings.component';

describe('device-local desktop update setting', () => {
  let fixture: ComponentFixture<FormlyDesktopUpdateSettingsComponent>;
  const state = signal({
    ...EMPTY_DESKTOP_UPDATE_STATE,
    capability: 'manual-download' as const,
  });
  const canCheck = signal(true);
  let setAutomaticChecks: jasmine.Spy;
  let init: jasmine.Spy;
  let snack: jasmine.SpyObj<SnackService>;

  beforeEach(async () => {
    state.set({ ...EMPTY_DESKTOP_UPDATE_STATE, capability: 'manual-download' });
    canCheck.set(true);
    setAutomaticChecks = jasmine.createSpy().and.callFake(async (isEnabled: boolean) => {
      state.update((value) => ({ ...value, isAutomaticCheckEnabled: isEnabled }));
    });
    init = jasmine.createSpy();
    snack = jasmine.createSpyObj('SnackService', ['open']);
    await TestBed.configureTestingModule({
      imports: [
        FormlyDesktopUpdateSettingsComponent,
        FormlyModule.forRoot(),
        TranslateModule.forRoot(),
      ],
      providers: [
        {
          provide: UpdateCheckService,
          useValue: { state, canCheck, init, setAutomaticChecks },
        },
        { provide: SnackService, useValue: snack },
      ],
    }).compileComponents();
    fixture = TestBed.createComponent(FormlyDesktopUpdateSettingsComponent);
    fixture.componentInstance.field = { props: {} };
    fixture.detectChanges();
  });

  it('renders local default-off state without a synced formControl or a save', () => {
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    expect(input.checked).toBeFalse();
    expect(setAutomaticChecks).not.toHaveBeenCalled();
    expect(init).toHaveBeenCalledTimes(1);
  });

  it('persists only an explicit toggle through main', async () => {
    const checkbox: MatCheckbox = fixture.debugElement.query(
      By.directive(MatCheckbox),
    ).componentInstance;
    await fixture.componentInstance.toggle(true, checkbox);
    fixture.detectChanges();
    expect(setAutomaticChecks).toHaveBeenCalledOnceWith(true);
    expect(
      (fixture.nativeElement.querySelector('input') as HTMLInputElement).checked,
    ).toBeTrue();
  });

  it('reverts a failed toggle and reports the save error', async () => {
    setAutomaticChecks.and.rejectWith(new Error('failed'));
    const checkbox: MatCheckbox = fixture.debugElement.query(
      By.directive(MatCheckbox),
    ).componentInstance;
    checkbox.checked = true;
    await fixture.componentInstance.toggle(true, checkbox);
    fixture.detectChanges();
    expect(checkbox.checked).toBeFalse();
    expect(snack.open).toHaveBeenCalledWith(jasmine.objectContaining({ type: 'ERROR' }));
    expect(fixture.componentInstance.isSaving()).toBeFalse();
  });

  it('hides the toggle for stores, managed and unavailable installations', () => {
    canCheck.set(false);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('input')).toBeNull();
  });
});
