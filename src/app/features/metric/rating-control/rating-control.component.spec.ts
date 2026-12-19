import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { RatingControlComponent } from './rating-control.component';

describe('RatingControlComponent', () => {
  let fixture: ComponentFixture<RatingControlComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [RatingControlComponent],
      providers: [provideTranslateService()],
    }).compileComponents();

    fixture = TestBed.createComponent(RatingControlComponent);
    fixture.componentRef.setInput('ratingLabelKeys', [
      'impact.one',
      'impact.two',
      'impact.three',
      'impact.four',
      'impact.five',
    ]);
    fixture.detectChanges();
  });

  it('emits the fifth rating when the fifth option is selected', () => {
    const emit = spyOn(fixture.componentInstance.valueChange, 'emit');
    const ratings = fixture.nativeElement.querySelectorAll('button');

    expect(ratings.length).toBe(5);
    ratings[4].click();

    expect(emit).toHaveBeenCalledOnceWith(5);
    expect(fixture.componentInstance.value()).toBe(5);
  });

  it('keeps a selected rating when clearing is disabled', () => {
    fixture.componentRef.setInput('maxRating', 3);
    fixture.componentRef.setInput('allowClear', false);
    fixture.detectChanges();

    const emit = spyOn(fixture.componentInstance.valueChange, 'emit');
    const ratings = fixture.nativeElement.querySelectorAll('button');

    expect(ratings.length).toBe(3);
    ratings[1].click();
    ratings[1].click();

    expect(emit).toHaveBeenCalledOnceWith(2);
    expect(fixture.componentInstance.value()).toBe(2);
  });

  it('uses the configured icons for each rating', () => {
    fixture.componentRef.setInput('maxRating', 3);
    fixture.componentRef.setInput('activeIcon', 'favorite');
    fixture.componentRef.setInput('inactiveIcon', 'favorite_border');
    fixture.detectChanges();

    const ratings = fixture.nativeElement.querySelectorAll('button');
    ratings[0].click();
    fixture.detectChanges();

    expect(ratings[0].querySelector('mat-icon')?.textContent?.trim()).toBe('favorite');
    expect(ratings[1].querySelector('mat-icon')?.textContent?.trim()).toBe(
      'favorite_border',
    );
  });

  it('does not clear a non-clearable rating with keyboard navigation', () => {
    fixture.componentRef.setInput('maxRating', 3);
    fixture.componentRef.setInput('allowClear', false);
    fixture.detectChanges();

    fixture.componentInstance.setValue(1);
    fixture.componentInstance.onKeydown(
      new KeyboardEvent('keydown', { key: 'ArrowLeft' }),
    );

    expect(fixture.componentInstance.value()).toBe(1);
  });
});
