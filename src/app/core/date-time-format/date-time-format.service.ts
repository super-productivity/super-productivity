import {
  computed,
  effect,
  inject,
  Injectable,
  InjectionToken,
  signal,
  untracked,
} from '@angular/core';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { GlobalConfigService } from '../../features/config/global-config.service';
import { DateAdapter } from '@angular/material/core';
import {
  DEFAULT_LANGUAGE,
  DEFAULT_LOCALE,
  DateTimeLocale,
  DateTimeLocales,
} from 'src/app/core/locale.constants';
import { TranslateService } from '@ngx-translate/core';
import { DateInputLocale, isDayFirstDateFormat } from './date-input-locale';

/** Whether `locale` (`undefined` = the browser default) renders 13:00 as "13". */
const uses24HourClock = (locale: string | undefined): boolean =>
  new Date(2000, 11, 31, 13, 0, 0)
    .toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
    .includes('13');

/**
 * Clock of the browser default locale, which native `<input type="time">`
 * follows regardless of our dateTimeLocale setting (#8565).
 * shortcut: approximates the native control via Intl — Chromium on Windows/macOS
 * and the Android WebView picker may also follow OS clock settings that Intl
 * does not expose; a per-platform check if users report a mismatch.
 */
export const SYSTEM_USES_24H_CLOCK = new InjectionToken<boolean>(
  'SYSTEM_USES_24H_CLOCK',
  {
    providedIn: 'root',
    factory: () => uses24HourClock(undefined),
  },
);

/**
 * Whether the locale writes numeric dates in Latin digits with plain
 * separators — the only shape `dateFormat` and `parseStringToDate` can read
 * (fa uses Persian digits and calendar, ar inserts RTL marks).
 */
const hasPlainNumericDate = (locale: string): boolean =>
  /^[0-9./\- ]+$/.test(new Date(2000, 11, 31).toLocaleDateString(locale));

/**
 * Locale used when no explicit dateTimeLocale is set. A non-English UI language
 * that differs from the browser's wins, otherwise a German UI on an en-US
 * browser shows 12h AM/PM (#8565). An English UI keeps the browser locale: it
 * is also what LanguageService falls back to for untranslated and auto-switched
 * languages (da-DK, ru-RU), so it says nothing about the preferred formats.
 * A UI language whose dates the app cannot read keeps the browser locale too.
 */
const resolveFallbackLocale = (
  browserLocale: string | undefined,
  uiLang: string | null | undefined,
): string => {
  if (!browserLocale) return uiLang || DEFAULT_LOCALE;
  if (!uiLang || uiLang === DEFAULT_LANGUAGE) return browserLocale;
  const isSameLanguage =
    new Intl.Locale(browserLocale).language === new Intl.Locale(uiLang).language;
  return isSameLanguage || !hasPlainNumericDate(uiLang) ? browserLocale : uiLang;
};

@Injectable({
  providedIn: 'root',
})
export class DateTimeFormatService {
  private readonly _globalConfigService = inject(GlobalConfigService);
  private _dateAdapter = inject(DateAdapter, { optional: true });
  private readonly _translateService = inject(TranslateService);
  private readonly _isSystem24Hour = inject(SYSTEM_USES_24H_CLOCK);
  private readonly _localeSig = signal<DateTimeLocale>(DEFAULT_LOCALE);
  // UI translation language, pushed in by LanguageService. Used for ISO text
  // labels and as a fallback when no explicit dateTimeLocale override is set.
  // Kept as a signal so locale-dependent computed values update reactively.
  private readonly _uiLangSig = signal<string | null>(null);

  // Signal for the locale to use
  readonly currentLocale = computed<DateTimeLocale>(() => {
    return this._globalConfigService.localization()?.dateTimeLocale || this._localeSig();
  });

  /**
   * UI locale for ISO weekday labels. `null` preserves the existing formatter
   * for every non-ISO option. The ISO option persists `sv` as a
   * backward-compatible sync marker.
   */
  readonly isoTextLocale = computed<string | null>(() => {
    const configuredLocale = this._globalConfigService.localization()?.dateTimeLocale;

    if (configuredLocale !== DateTimeLocales.sv) {
      return null;
    }

    return this._uiLangSig() || this._translateLang() || DEFAULT_LANGUAGE;
  });

  /**
   * Locale for spelled-out weekday/month names (e.g. "Wed", "July"). Under the
   * ISO 8601 option this resolves to the UI language, so names aren't shown in
   * Swedish (the `sv` sync sentinel) — mirrors the calendar fix in `CustomDateAdapter`.
   * Numeric dates and clock times must keep `currentLocale()` instead, so ISO
   * stays YYYY-MM-DD and the 24h clock is preserved (#8987 follow-up).
   */
  readonly textLocale = computed<string>(
    () => this.isoTextLocale() ?? this.currentLocale(),
  );

  /**
   * Locale for compact month/day dates ("12/25"). Swedish writes those
   * day-first, so under the ISO 8601 option (persisted as `sv`) they follow
   * ISO's month-before-day order via en-US instead (#11348). Keyed off the
   * configured option, not the resolved locale: a Swedish UI on auto resolves
   * to `sv` too and keeps its own day-first dates. Yearly repeat-rule labels
   * still use `currentLocale()` and stay day-first under ISO (#8987).
   */
  readonly monthDayLocale = computed<DateTimeLocale>(() =>
    this.isoTextLocale() === null ? this.currentLocale() : DateTimeLocales.en_us,
  );

  /** Test formats to detect locale-specific date formats (e.g., DD/MM vs MM/DD) */
  private readonly _testFormats = computed(() => {
    const locale = this.currentLocale();
    const testDate = new Date(2000, 11, 31, 13, 0, 0);

    return {
      date: {
        // "12/31/2000" (en-US) | "31/12/2000" (en-GB)
        raw: testDate.toLocaleDateString(locale),
        // "MM/dd/yyyy" (en-US) | "dd/MM/yyyy" (en-GB)
        format: testDate
          .toLocaleDateString(locale)
          .replace('31', 'dd')
          .replace('12', 'MM')
          .replace('2000', 'yyyy'),
      },
    };
  });

  // Whether the current locale uses a 24-hour clock (schedule views, time input choice)
  readonly is24HourFormat = computed(() => uses24HourClock(this.currentLocale()));

  /**
   * Time entry fields keep the native `<input type="time">` (mobile clock
   * wheel, OS picker) only when it already shows the configured 12h/24h clock;
   * otherwise they switch to MatTimepicker, which formats via the adapter
   * locale this service owns (#8565).
   */
  readonly useNativeTimeInput = computed(
    () => this.is24HourFormat() === this._isSystem24Hour,
  );

  /** Detects the actual date format based on locale ('dd/MM/yyyy', 'MM/dd/yyyy', 'dd.MM.yyyy', etc) */
  readonly dateFormat = computed(() => {
    const localizedDate = this._testFormats().date;

    return {
      raw: localizedDate.format,
      humanReadable: localizedDate.format.toUpperCase(),
    };
  });

  /**
   * How typed dates (`@`/`!` short syntax) are read: the UI language's date
   * words on top of English, and `3/1` in the order the app displays dates, so
   * typing matches what the user sees. The order follows the date format, not
   * the UI language: an English UI cannot tell en-US (3/1 = March 1) from
   * en-GB (3/1 = 3 January); the date format can (#9340).
   */
  readonly dateInputLocale = computed<DateInputLocale>(() => ({
    language: this._uiLangSig() || DEFAULT_LANGUAGE,
    isDayFirst: isDayFirstDateFormat(this.dateFormat().raw),
  }));

  constructor() {
    // This effect is the single owner of the date adapter locale: it resolves
    // the effective locale (explicit override first, UI language only as a
    // fallback) and is the sole writer. Other services must register intent via
    // setUiLanguage() rather than set the adapter, otherwise an explicit
    // dateTimeLocale override gets clobbered (e.g. #8565: 24h ja-jp shown 12h).
    effect(() => {
      const cfgValue = this._globalConfigService.localization()?.dateTimeLocale;
      // Track the UI language so a language change re-applies the fallback.
      const uiLang = this._uiLangSig();
      if (cfgValue) {
        this._setDateAdapterLocale(cfgValue);
      } else {
        const fallbackLocale = resolveFallbackLocale(
          this._translateService.getBrowserCultureLang?.()?.toLowerCase(),
          uiLang || this._translateLang(),
        );
        this._setDateAdapterLocale(fallbackLocale as DateTimeLocale);
      }
    });
  }

  /**
   * Register the active UI translation language as a fallback for the date
   * adapter locale (used only when no explicit dateTimeLocale is set). The
   * owning effect resolves and applies the effective locale — this is how other
   * services influence the adapter without clobbering an override (see #8565).
   */
  setUiLanguage(lng: string): void {
    this._uiLangSig.set(lng);
  }

  /**
   * ngx-translate's current (else fallback) language, the pre-`setUiLanguage`
   * fallback. Read untracked: its getters read signals, and `_uiLangSig` is
   * the language trigger for the effect and `isoTextLocale`.
   */
  private _translateLang(): string | null {
    return untracked(
      () =>
        this._translateService.getCurrentLang?.() ||
        this._translateService.getFallbackLang?.() ||
        null,
    );
  }

  /**
   * Apply the locale to the date adapter. Private by design: only the owning
   * effect may write the adapter locale, so an explicit dateTimeLocale override
   * cannot be clobbered (see #8565).
   */
  private _setDateAdapterLocale(locale: DateTimeLocale): void {
    if (this._dateAdapter && typeof this._dateAdapter.setLocale === 'function') {
      this._dateAdapter.setLocale(locale);
    }
    this._localeSig.set(locale);
  }

  /**
   * Format a timestamp to time string based on locale format
   *
   * @example
   * // For en-US locale
   * formatTime(new Date(2000, 11, 31, 13, 0, 0).getTime()); // 1:00 PM
   *
   * // For en-GB locale
   * formatTime(new Date(2000, 11, 31, 13, 0, 0).getTime()); // 13:00
   */
  formatTime(timestamp: number, locale: DateTimeLocale = this.currentLocale()): string {
    return new Date(timestamp).toLocaleTimeString(locale, {
      hour: 'numeric',
      minute: 'numeric',
    });
  }

  /**
   * Format a date to string based on locale format
   *
   * @example
   * // For en-US locale
   * formatDate(new Date(2000, 11, 31), 'en-US'); // 12/31/2000
   *
   * // For en-GB locale
   * formatDate(new Date(2000, 11, 31), 'en-GB'); // 31/12/2000
   */
  formatDate(date: Date, locale: DateTimeLocale = this.currentLocale()): string {
    const formatter = new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });

    return formatter.format(date);
  }

  // Extract separator from format string
  extractSeparator(format: string): string {
    const foundSeparator = format.match(/[^\w]+/)?.[0];
    return foundSeparator || '/';
  }

  /**
   * Parse a string date based on locale format
   * Supported formats: `DD/MM/YYYY`, `MM/DD/YYYY`, `DD.MM.YYYY`, `DD. MM. YYYY`, etc
   * Time parsing is not supported - will be set to 00:00:00
   *
   * @example
   * // For en-US locale
   * parseStringToDate('12/31/2000', 'MM/dd/yyyy'); // Date object for Dec 31, 2000
   *
   * // For en-GB locale
   * parseStringToDate('31/12/2000', 'dd/MM/yyyy'); // Date object for Dec 31, 2000
   *
   * // For ru-RU locale
   * parseStringToDate('31.12.2000', 'dd.MM.yyyy'); // Date object for Dec 31, 2000
   *
   * // For ko-KR locale
   * parseStringToDate('2000. 12. 31.', 'yyyy. MM. dd.'); // Date object for Dec 31, 2000
   */
  parseStringToDate(dateString: string, format: string): Date | null {
    const separator = this.extractSeparator(format);
    const formatParts = format.split(separator);
    const dateParts = dateString
      .trim()
      .split(separator)
      .filter((part) => part.trim() !== '');

    // Basic validation to ensure we have the expected number of parts
    if (formatParts.length !== 3 || dateParts.length !== 3) return null;

    // Build a format mapping by matching positions
    const values: Record<string, number> = {};
    formatParts.forEach((formatPart, i) => {
      const key = formatPart
        .trim()
        .toLowerCase() // normalize to lowercase for easier matching
        .replace(/[^\w]+/g, '');
      const val = parseInt(dateParts[i].trim(), 10);
      if (isNaN(val)) return;
      values[key] = val;
    });

    const year = values['yyyy'];
    const month = values['mm'];
    const day = values['dd'];

    if (year === undefined || month === undefined || day === undefined) return null;
    if (year.toString().length !== 4 || day > 31 || day < 1 || month > 12 || month < 1) {
      return null;
    }

    const date = new Date(year, month - 1, day);

    // Validate the date by checking if constructed date matches input values
    const isValid =
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day;

    return isValid ? date : null;
  }
}
