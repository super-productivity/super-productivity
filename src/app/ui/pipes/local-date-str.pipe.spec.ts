import { TestBed } from '@angular/core/testing';
import { LocalDateStrPipe } from './local-date-str.pipe';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { TranslateService } from '@ngx-translate/core';
import { DateService } from '../../core/date/date.service';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DateTimeLocale, DateTimeLocales } from '../../core/locale.constants';

describe('LocalDateStrPipe', () => {
  let pipe: LocalDateStrPipe;
  let mockDateTimeFormatService: jasmine.SpyObj<DateTimeFormatService>;
  let mockTranslateService: jasmine.SpyObj<TranslateService>;
  let mockDateService: jasmine.SpyObj<DateService>;

  beforeEach(() => {
    mockDateTimeFormatService = jasmine.createSpyObj('DateTimeFormatService', [
      'monthDayLocale',
      'currentLocale',
    ]);
    mockDateTimeFormatService.monthDayLocale.and.returnValue(DateTimeLocales.en_us);
    mockDateTimeFormatService.currentLocale.and.returnValue(DateTimeLocales.en_us);

    mockTranslateService = jasmine.createSpyObj('TranslateService', ['instant']);
    mockTranslateService.instant.and.callFake((key: string) => {
      if (key === 'G.TODAY_TAG_TITLE') return 'Today';
      return key;
    });

    mockDateService = jasmine.createSpyObj('DateService', ['todayStr']);
    mockDateService.todayStr.and.callFake(() => getDbDateStr());

    TestBed.configureTestingModule({
      providers: [
        LocalDateStrPipe,
        { provide: DateTimeFormatService, useValue: mockDateTimeFormatService },
        { provide: TranslateService, useValue: mockTranslateService },
        { provide: DateService, useValue: mockDateService },
      ],
    });

    pipe = TestBed.inject(LocalDateStrPipe);
  });

  it('should create the pipe', () => {
    expect(pipe).toBeTruthy();
  });

  it('should return null for null input', () => {
    expect(pipe.transform(null)).toBeNull();
  });

  it('should return null for undefined input', () => {
    expect(pipe.transform(undefined)).toBeNull();
  });

  it('should return null for invalid date string', () => {
    expect(pipe.transform('invalid-date')).toBeNull();
  });

  it('should return "Today" when value matches todayStr', () => {
    mockDateService.todayStr.and.returnValue('2026-05-10');
    expect(pipe.transform('2026-05-10')).toBe('Today');
    expect(mockTranslateService.instant).toHaveBeenCalled();
  });

  it('should format date when todayStr is overridden to empty string', () => {
    mockDateService.todayStr.and.returnValue('2026-05-10');
    const result = pipe.transform('2026-05-10', '');
    expect(result).not.toBe('Today');
    expect(result).toContain('10');
  });

  it('should format a non-today date string', () => {
    mockDateService.todayStr.and.returnValue('2026-05-10');
    const result = pipe.transform('2026-05-01');
    expect(result).not.toBe('Today');
    expect(result).toContain('1');
  });

  // With a start-of-next-day offset, 01:00 still belongs to yesterday;
  // the calendar day would format it as a normal date instead of "Today".
  it('should format logical today as "Today" when called past midnight without today arg', () => {
    jasmine.clock().install();
    // calendar day 2026-01-06; the DateService mock's logical today is 2026-01-05
    jasmine.clock().mockDate(new Date(2026, 0, 6, 1));
    mockDateService.todayStr.and.returnValue('2026-01-05');
    try {
      expect(pipe.transform('2026-01-05')).toBe('Today');
    } finally {
      jasmine.clock().uninstall();
    }
  });
});

describe('LocalDateStrPipe year on badges (#10804)', () => {
  let pipe: LocalDateStrPipe;
  // The app's today as DateService reports it (start-of-next-day offset applied)
  let appToday: string;
  let currentLocale: DateTimeLocale;
  let monthDayLocale: DateTimeLocale;

  beforeEach(() => {
    appToday = '2026-10-28';
    currentLocale = DateTimeLocales.en_us;
    monthDayLocale = DateTimeLocales.en_us;
    TestBed.configureTestingModule({
      providers: [
        LocalDateStrPipe,
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: () => currentLocale,
            monthDayLocale: () => monthDayLocale,
          },
        },
        { provide: TranslateService, useValue: { instant: () => 'Today' } },
        { provide: DateService, useValue: { todayStr: () => appToday } },
      ],
    });
    pipe = TestBed.inject(LocalDateStrPipe);
  });

  it('shows only month and day within the current year', () => {
    expect(pipe.transform('2026-12-20', '2026-10-28')).toBe('12/20');
  });

  it('adds a 2-digit year outside the current year', () => {
    expect(pipe.transform('2027-06-01', '2026-10-28')).toBe('6/1/27');
    expect(pipe.transform('2025-12-31', '2026-10-28')).toBe('12/31/25');
  });

  it("uses DateService's today, not the wall clock, when no today string is given", () => {
    appToday = '2031-03-01';
    expect(pipe.transform('2031-03-01')).toBe('Today');
    expect(pipe.transform('2031-12-20')).toBe('12/20');
    expect(pipe.transform('2026-12-20')).toBe('12/20/26');
  });

  describe('just after midnight on New Year (start of next day at 4:00)', () => {
    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2027, 0, 1, 1, 0)); // wall clock: 2027
      appToday = '2026-12-31'; // the app's day is still Dec 31, 2026
    });
    afterEach(() => jasmine.clock().uninstall());

    it("takes the year from the app's day, not the wall clock", () => {
      expect(pipe.transform('2026-12-30')).toBe('12/30');
      expect(pipe.transform('2027-01-02')).toBe('1/2/27');
    });
  });

  it('takes the year from DateService for an invalid today string, without showing "Today"', () => {
    expect(pipe.transform('2026-10-28', '')).toBe('10/28');
    expect(pipe.transform('2026-10-28', 'garbage')).toBe('10/28');
    expect(pipe.transform('2027-06-01', '')).toBe('6/1/27');
  });

  it('under ISO 8601: month-first this year, the full ISO date for other years', () => {
    // The ISO option is stored as sv; compact month/day dates use en-US (#11348)
    currentLocale = DateTimeLocales.sv;
    monthDayLocale = DateTimeLocales.en_us;
    expect(pipe.transform('2026-12-20', '2026-10-28')).toBe('12/20');
    expect(pipe.transform('2027-06-01', '2026-10-28')).toBe('2027-06-01');
  });
});
