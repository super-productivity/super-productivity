import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { T } from '../../../t.const';
import { AppFeaturesConfig } from '../../config/global-config.model';
import { GlobalConfigService } from '../../config/global-config.service';
import { QuickTourService } from '../quick-tour.service';
import { QuickTourCardComponent } from './quick-tour-card.component';

const ALL_ON: Partial<AppFeaturesConfig> = {
  isBoardsEnabled: true,
  isSchedulerEnabled: true,
  isHabitsEnabled: true,
  isFocusModeEnabled: true,
  isFinishDayEnabled: true,
  isIssuesPanelEnabled: true,
};

describe('QuickTourCardComponent', () => {
  let fixture: ComponentFixture<QuickTourCardComponent>;
  let appFeatures: WritableSignal<Partial<AppFeaturesConfig>>;
  let sync: WritableSignal<{ isEnabled: boolean }>;
  let stepNr: WritableSignal<number>;
  let previous: jasmine.Spy;

  const render = (): HTMLElement => {
    fixture = TestBed.createComponent(QuickTourCardComponent);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  const featureLabels = (el: HTMLElement): string[] =>
    Array.from(el.querySelectorAll('.features li span')).map(
      (span) => span.textContent?.trim() ?? '',
    );

  beforeEach(() => {
    appFeatures = signal({ ...ALL_ON });
    sync = signal({ isEnabled: false });
    stepNr = signal(1);
    previous = jasmine.createSpy('previous');
    TestBed.configureTestingModule({
      imports: [QuickTourCardComponent],
      providers: [
        provideTranslateService(),
        { provide: GlobalConfigService, useValue: { appFeatures, sync } },
        { provide: LayoutService, useValue: { isShowMobileBottomNav: signal(false) } },
        {
          provide: QuickTourService,
          useValue: {
            end: jasmine.createSpy('end'),
            openSettings: jasmine.createSpy('openSettings'),
            previous,
            stepNr: () => stepNr(),
          },
        },
      ],
    });
  });

  it('lists only the features that are still off, by their Settings labels', () => {
    appFeatures.set({ ...ALL_ON, isHabitsEnabled: false, isFocusModeEnabled: false });
    const el = render();
    expect(featureLabels(el)).toEqual([
      T.GCF.APP_FEATURES.HABITS,
      T.GCF.APP_FEATURES.FOCUS_MODE,
    ]);
  });

  it('leaves out the feature list when every feature is on', () => {
    const el = render();
    expect(el.querySelector('.features')).toBeNull();
    expect(el.querySelector('.intro')).toBeNull();
    expect(el.textContent).toContain(T.ONBOARDING.WANT_MORE.SYNC);
  });

  it('leaves out the sync line once sync is set up', () => {
    appFeatures.set({ ...ALL_ON, isBoardsEnabled: false });
    sync.set({ isEnabled: true });
    const el = render();
    expect(featureLabels(el)).toEqual([T.GCF.APP_FEATURES.BOARDS]);
    expect(el.textContent).not.toContain(T.ONBOARDING.WANT_MORE.SYNC);
  });

  it('shows Back after the first step and returns to the previous step', () => {
    stepNr.set(2);
    const el = render();
    const buttons = el.querySelectorAll<HTMLButtonElement>('.card-action');

    expect(buttons.length).toBe(3);
    buttons.item(0).click();
    expect(previous).toHaveBeenCalled();
  });

  it('does not show Back on the first step', () => {
    const el = render();

    expect(el.querySelectorAll('.card-action').length).toBe(2);
  });
});
