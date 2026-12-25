import { registerLocaleData } from '@angular/common';
import localeDe from '@angular/common/locales/de';
import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { DateAdapter } from '@angular/material/core';
import { By } from '@angular/platform-browser';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { Subject } from 'rxjs';

import { HeatmapComponent, HeatmapData } from './heatmap.component';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { getDbDateStr } from '../../util/get-db-date-str';

@Component({
  standalone: true,
  imports: [HeatmapComponent],
  template: `<heatmap [data]="data" />`,
})
class TestHostComponent {
  data: HeatmapData = {
    monthLabels: ['Jan'],
    weeks: [
      {
        days: [
          {
            date: new Date(2026, 0, 1),
            dateStr: '2026-01-01',
            taskCount: 0,
            timeSpent: 0,
            level: 0,
          },
          {
            date: new Date(2026, 0, 2),
            dateStr: '2026-01-02',
            taskCount: 1,
            timeSpent: 60000,
            level: 4,
          },
          null,
        ],
      },
    ],
  };
}

const createYear = (year: number, taskCount = 0): HeatmapData => {
  const weeks: HeatmapData['weeks'] = [];
  for (let day = 1; day <= 365; day++) {
    const date = new Date(year, 0, day);
    if (day % 7 === 1) {
      weeks.push({ days: [] });
    }
    weeks[weeks.length - 1].days.push({
      date,
      dateStr: getDbDateStr(date),
      taskCount,
      timeSpent: 0,
      level: 0,
    });
  }
  return { monthLabels: [], weeks };
};

/** Shows about 17 of the 53 weeks. */
@Component({
  imports: [HeatmapComponent],
  template: `
    <div style="width: 300px">
      <heatmap
        [data]="data()"
        [scrollToDay]="day()"
      />
    </div>
  `,
})
class YearHostComponent {
  readonly data = signal(createYear(2026));
  readonly day = signal('2026-12-22');
}

// Stand-ins for the locale-aware names `CustomDateAdapter` returns, distinct from
// the English defaults so a hardcoded fallback would fail the assertions.
const LOCALIZED_DAY_NAMES = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

const TRANSLATIONS = {
  HEATMAP: {
    DAY_TOOLTIP: {
      ONE: '{{date}}: {{taskCount}} Aufgabe, {{timeSpent}}',
      OTHER: '{{date}}: {{taskCount}} Aufgaben, {{timeSpent}}',
    },
    LEGEND_LESS: 'Weniger',
    LEGEND_MORE: 'Mehr',
  },
};

describe('HeatmapComponent', () => {
  let fixture: ComponentFixture<TestHostComponent>;
  let firstDayOfWeek: number;
  const localeSig = signal<string>('en-US');

  beforeAll(() => {
    // formatDate needs locale data registered for non-default locales.
    registerLocaleData(localeDe, 'de-DE');
  });

  beforeEach(async () => {
    document.body.classList.add('isDarkTheme');
    document.body.style.setProperty('--c-light-05', 'rgba(255, 255, 255, 0.05)');
    document.body.style.setProperty('--ink-on-channel', '255, 255, 255');
    document.body.style.setProperty('--c-primary', 'rgb(90, 150, 255)');
    firstDayOfWeek = 0;
    localeSig.set('en-US');

    await TestBed.configureTestingModule({
      imports: [TestHostComponent],
      providers: [
        provideTranslateService(),
        {
          provide: DateAdapter,
          useValue: {
            getFirstDayOfWeek: () => firstDayOfWeek,
            getDayOfWeekNames: () => LOCALIZED_DAY_NAMES,
            localeChanges: new Subject<void>(),
          },
        },
        {
          provide: DateTimeFormatService,
          useValue: { currentLocale: localeSig },
        },
      ],
    }).compileComponents();

    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('de', TRANSLATIONS);
    translateService.use('de');

    fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();
  });

  afterEach(() => {
    document.body.classList.remove('isDarkTheme');
    document.body.style.removeProperty('--c-light-05');
    document.body.style.removeProperty('--ink-on-channel');
    document.body.style.removeProperty('--c-primary');
    fixture.destroy();
  });

  it('keeps dark-theme empty heatmap days transparent', () => {
    const emptyDay = fixture.nativeElement.querySelector('.day.empty') as HTMLElement;

    expect(getComputedStyle(emptyDay).backgroundColor).toBe('rgba(0, 0, 0, 0)');
    expect(getComputedStyle(emptyDay).boxShadow).toBe('none');
  });

  it('keeps dark-theme inactive heatmap days borderless', () => {
    const inactiveDay = fixture.nativeElement.querySelector(
      '.day.level-0',
    ) as HTMLElement;

    const computed = getComputedStyle(inactiveDay);
    expect(computed.backgroundColor).toBe('rgba(255, 255, 255, 0.16)');
    expect(computed.boxShadow).not.toContain('rgba(255, 255, 255');
  });

  it('keeps the dark-theme legend borderless', () => {
    const inactiveLegendItem = fixture.nativeElement.querySelector(
      '.legend-item.level-0',
    ) as HTMLElement;

    const computed = getComputedStyle(inactiveLegendItem);
    expect(computed.boxShadow).not.toContain('rgba(255, 255, 255');
    expect(computed.backgroundColor).toBe('rgba(255, 255, 255, 0.16)');
  });

  it('uses a light inset keyboard focus ring with a dark edge on the strongest shade', () => {
    const host = fixture.nativeElement as HTMLElement;
    host.style.setProperty('--c-light-90', 'rgba(255, 255, 255, 0.9)');
    host.style.setProperty('--c-dark-90', 'rgba(0, 0, 0, 0.9)');
    host.style.setProperty('--focus-ring-width', '2px');
    host.style.setProperty('--transition-fast', 'none');
    const cell = host.querySelector<HTMLElement>('.day.level-4')!;
    cell.focus();

    const computed = getComputedStyle(cell);
    expect(computed.outlineColor).toBe('rgba(255, 255, 255, 0.9)');
    expect(computed.outlineStyle).toBe('solid');
    expect(parseFloat(computed.outlineOffset)).toBeLessThan(0);
    expect(computed.boxShadow).toContain('rgba(0, 0, 0, 0.9)');
    expect(computed.boxShadow).toContain('inset');
  });

  it('takes weekday abbreviations from the locale-aware date adapter', () => {
    const renderedLabels = Array.from(
      fixture.nativeElement.querySelectorAll('.day-label') as NodeListOf<HTMLElement>,
    ).map((el) => el.textContent?.trim());

    expect(renderedLabels).toEqual(LOCALIZED_DAY_NAMES);
  });

  it('rotates the localized weekday abbreviations by the first day of week', () => {
    firstDayOfWeek = 1;
    fixture = TestBed.createComponent(TestHostComponent);
    fixture.detectChanges();

    expect(
      fixture.debugElement
        .query(By.directive(HeatmapComponent))
        .componentInstance.dayLabels(),
    ).toEqual(['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']);
  });

  it('translates the legend labels', () => {
    const legendText = (
      fixture.nativeElement.querySelector('.heatmap-legend') as HTMLElement
    ).textContent;

    expect(legendText).toContain('Weniger');
    expect(legendText).toContain('Mehr');
  });

  it('translates day tooltips and picks the plural form by task count', () => {
    const days = Array.from(
      fixture.nativeElement.querySelectorAll('.day') as NodeListOf<HTMLElement>,
    );

    expect(days[0].title).toBe('1/1/26: 0 Aufgaben, -');
    expect(days[1].title).toBe('1/2/26: 1 Aufgabe, 1m');
    // Days outside the range render without a tooltip.
    expect(days[2].title).toBe('');
  });

  it('formats tooltip dates with the date locale, independent of the UI language', () => {
    const days = Array.from(
      fixture.nativeElement.querySelectorAll('.day') as NodeListOf<HTMLElement>,
    );

    expect(days[0].title).toBe('1/1/26: 0 Aufgaben, -');
    expect(days[1].title).toBe('1/2/26: 1 Aufgabe, 1m');

    localeSig.set('de-DE');
    fixture.detectChanges();

    expect(days[0].title).toBe('01.01.26: 0 Aufgaben, -');
    expect(days[1].title).toBe('02.01.26: 1 Aufgabe, 1m');
  });

  describe('scrollToDay', () => {
    let yearFixture: ComponentFixture<YearHostComponent>;

    const render = (day?: string): HTMLElement => {
      yearFixture = TestBed.createComponent(YearHostComponent);
      if (day) {
        yearFixture.componentInstance.day.set(day);
      }
      yearFixture.detectChanges();
      return yearFixture.nativeElement.querySelector('.scrollable-content');
    };
    const weekRight = (scrollEl: HTMLElement, index: number): number =>
      scrollEl.querySelectorAll('.week')[index].getBoundingClientRect().right -
      scrollEl.getBoundingClientRect().left;

    afterEach(() => yearFixture.destroy());

    it('ends the visible part with the week of that day', () => {
      const scrollEl = render();
      const week = 50; // Dec 17 to 23
      expect(weekRight(scrollEl, week)).toBeCloseTo(scrollEl.clientWidth, 0);
    });

    it('starts keyboard navigation on the day brought into view', () => {
      const scrollEl = render();
      const activeDay = scrollEl.querySelector('.day[tabindex="0"]');
      expect(activeDay?.getAttribute('aria-label')).toContain('12/22/26');
    });

    it('stays at January while that week is in view', () => {
      expect(render('2026-02-10').scrollLeft).toBe(0);
    });

    it('keeps the position when only the numbers change', () => {
      const scrollEl = render();
      scrollEl.scrollTo({ left: 0, behavior: 'instant' });

      yearFixture.componentInstance.data.set(createYear(2026, 3));
      yearFixture.detectChanges();

      expect(scrollEl.scrollLeft).toBe(0);
    });

    it('returns to the day after a look at another year', () => {
      const scrollEl = render();
      const start = scrollEl.scrollLeft;
      yearFixture.componentInstance.data.set(createYear(2025));
      yearFixture.detectChanges();
      expect(scrollEl.scrollLeft).toBe(start);
      scrollEl.scrollTo({ left: 0, behavior: 'instant' });

      yearFixture.componentInstance.data.set(createYear(2026));
      yearFixture.detectChanges();
      expect(scrollEl.scrollLeft).toBe(start);
    });
  });
});
