import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { DateTimeFormatService } from '../date-time-format/date-time-format.service';
import { LanguageCode } from '../locale.constants';
import { LanguageService } from './language.service';

describe('LanguageService', () => {
  let service: LanguageService;
  let translateService: jasmine.SpyObj<TranslateService>;

  const setSystemLanguage = (locale: string): void => {
    translateService.getBrowserCultureLang.and.returnValue(locale);
    translateService.getBrowserLang.and.returnValue(locale.split('-')[0]);
  };

  beforeEach(() => {
    translateService = jasmine.createSpyObj<TranslateService>('TranslateService', [
      'use',
      'getBrowserCultureLang',
      'getBrowserLang',
    ]);
    setSystemLanguage('en-US');

    TestBed.configureTestingModule({
      providers: [
        LanguageService,
        { provide: TranslateService, useValue: translateService },
        {
          provide: DateTimeFormatService,
          useValue: { setUiLanguage: jasmine.createSpy('setUiLanguage') },
        },
      ],
    });
    service = TestBed.inject(LanguageService);
  });

  describe('setLng() without a chosen language', () => {
    Object.values(LanguageCode).forEach((lng) => {
      it(`starts in the system language "${lng}"`, () => {
        setSystemLanguage(lng);

        service.setLng(undefined);

        expect(service.currentLanguage()).toBe(lng);
        expect(translateService.use).toHaveBeenCalledOnceWith(lng);
      });
    });

    [
      ['ja-JP', LanguageCode.ja],
      ['zh-CN', LanguageCode.zh],
      ['zh-TW', LanguageCode.zh_tw],
      ['pt-BR', LanguageCode.pt_br],
    ].forEach(([locale, lng]) => {
      it(`maps the system locale "${locale}" to "${lng}"`, () => {
        setSystemLanguage(locale);

        service.setLng(undefined);

        expect(service.currentLanguage()).toBe(lng as LanguageCode);
      });
    });

    it('starts in English when the app lacks the system language', () => {
      setSystemLanguage('eu-ES');

      service.setLng(undefined);

      expect(service.currentLanguage()).toBe(LanguageCode.en);
    });
  });

  it('prefers the chosen language to the system language', () => {
    setSystemLanguage('ja-JP');

    service.setLng(LanguageCode.en);

    expect(service.currentLanguage()).toBe(LanguageCode.en);
  });

  it('uses the system language when the app lacks the chosen one', () => {
    setSystemLanguage('ja-JP');

    service.setLng('xx' as LanguageCode);

    expect(service.currentLanguage()).toBe(LanguageCode.ja);
  });
});
