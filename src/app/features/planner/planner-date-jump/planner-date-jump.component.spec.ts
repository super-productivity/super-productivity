import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MatNativeDateModule } from '@angular/material/core';
import { signal } from '@angular/core';
import { provideTranslateService } from '@ngx-translate/core';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { PlannerDateJumpComponent } from './planner-date-jump.component';

describe('PlannerDateJumpComponent', () => {
  let fixture: ComponentFixture<PlannerDateJumpComponent>;
  let component: PlannerDateJumpComponent;
  const todayDateStr = signal('2026-02-16');

  beforeEach(() => {
    todayDateStr.set('2026-02-16');

    TestBed.configureTestingModule({
      imports: [PlannerDateJumpComponent, MatNativeDateModule],
      providers: [
        provideTranslateService(),
        {
          provide: GlobalTrackingIntervalService,
          useValue: { todayDateStr },
        },
      ],
    });

    fixture = TestBed.createComponent(PlannerDateJumpComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('starts from the visible day, or today before a day is visible', () => {
    expect(component.startAt()).toEqual(new Date(2026, 1, 16));

    fixture.componentRef.setInput('visibleDayDate', '2026-08-24');
    fixture.detectChanges();

    expect(component.startAt()).toEqual(new Date(2026, 7, 24));
  });

  it('does not allow choosing a day before today', () => {
    expect(component.minDate()).toEqual(new Date(2026, 1, 16));
  });

  it('emits the selected day as a database date string', () => {
    const emitted: string[] = [];
    component.dateSelected.subscribe((date) => emitted.push(date));

    component.onDateSelected(new Date(2026, 7, 24));

    expect(emitted).toEqual(['2026-08-24']);
  });

  it('ignores a cleared or invalid picker value', () => {
    const emitted: string[] = [];
    component.dateSelected.subscribe((date) => emitted.push(date));

    component.onDateSelected(null);
    component.onDateSelected(new Date('invalid'));

    expect(emitted).toEqual([]);
  });
});
