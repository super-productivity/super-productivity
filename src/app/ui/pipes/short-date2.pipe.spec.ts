import { TestBed } from '@angular/core/testing';
import { DateAdapter, MatNativeDateModule } from '@angular/material/core';
import { provideMockStore } from '@ngrx/store/testing';
import { TranslateService } from '@ngx-translate/core';
import { ShortDate2Pipe } from './short-date2.pipe';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { CustomDateAdapter } from '../../core/date-time-format/custom-date-adapter';
import { DEFAULT_GLOBAL_CONFIG } from '../../features/config/default-global-config.const';
import { DateTimeLocales } from '../../core/locale.constants';

describe('ShortDate2Pipe', () => {
  // Real DateTimeFormatService, so the test pins which locale the pipe asks for
  const setup = (dateTimeLocale: string | null, uiLang: string): ShortDate2Pipe => {
    TestBed.configureTestingModule({
      imports: [MatNativeDateModule],
      providers: [
        ShortDate2Pipe,
        DateTimeFormatService,
        { provide: DateAdapter, useClass: CustomDateAdapter },
        {
          provide: TranslateService,
          useValue: {
            getCurrentLang: () => uiLang,
            getFallbackLang: () => 'en',
            getBrowserCultureLang: () => 'en-US',
          },
        },
        provideMockStore({
          initialState: {
            globalConfig: {
              ...DEFAULT_GLOBAL_CONFIG,
              localization: { ...DEFAULT_GLOBAL_CONFIG.localization, dateTimeLocale },
            },
          },
        }),
      ],
    });
    TestBed.inject(DateTimeFormatService).setUiLanguage(uiLang);
    TestBed.flushEffects();
    return TestBed.inject(ShortDate2Pipe);
  };

  it('shows month first under the ISO 8601 option (#11348)', () => {
    expect(setup(DateTimeLocales.sv, 'en').transform('2026-12-25')).toBe('12/25');
  });

  it('keeps day first for a Swedish UI that did not pick ISO (#11348)', () => {
    expect(setup(null, 'sv').transform('2026-12-25')).toBe('25/12');
  });
});
