import { TestBed, fakeAsync, tick, discardPeriodicTasks } from '@angular/core/testing';
import { EnvironmentInjector, runInInjectionContext } from '@angular/core';
import { provideTranslateService } from '@ngx-translate/core';
import { FocusModeCountdownComponent } from './focus-mode-countdown.component';

describe('FocusModeCountdownComponent', () => {
  let component: FocusModeCountdownComponent;
  let environmentInjector: EnvironmentInjector;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideTranslateService()],
    });

    environmentInjector = TestBed.inject(EnvironmentInjector);

    runInInjectionContext(environmentInjector, () => {
      component = new FocusModeCountdownComponent();
    });
  });

  describe('initialization', () => {
    it('should initialize countdownValue to 5', () => {
      expect(component.countdownValue()).toBe(5);
    });

    it('should initialize rocketState to pulse-5', () => {
      expect(component.rocketState()).toBe('pulse-5');
    });
  });

  describe('countdown behavior', () => {
    it('should decrement countdown value each second', fakeAsync(() => {
      component.ngOnInit();

      expect(component.countdownValue()).toBe(5);

      tick(1000);
      expect(component.countdownValue()).toBe(4);

      tick(1000);
      expect(component.countdownValue()).toBe(3);

      tick(1000);
      expect(component.countdownValue()).toBe(2);

      tick(1000);
      expect(component.countdownValue()).toBe(1);

      tick(1000);
      expect(component.countdownValue()).toBe(0);

      discardPeriodicTasks();
    }));

    it('should update rocketState with each countdown tick', fakeAsync(() => {
      component.ngOnInit();

      expect(component.rocketState()).toBe('pulse-5');

      tick(1000);
      expect(component.rocketState()).toBe('pulse-4');

      tick(1000);
      expect(component.rocketState()).toBe('pulse-3');

      tick(1000);
      expect(component.rocketState()).toBe('pulse-2');

      tick(1000);
      expect(component.rocketState()).toBe('pulse-1');

      discardPeriodicTasks();
    }));

    it('should set rocketState to launch when countdown reaches 0', fakeAsync(() => {
      component.ngOnInit();

      tick(5000);
      expect(component.rocketState()).toBe('launch');

      discardPeriodicTasks();
    }));

    it('should emit countdownComplete after launch delay', fakeAsync(() => {
      const completeSpy = spyOn(component.countdownComplete, 'emit');
      component.ngOnInit();

      tick(5000); // Countdown completes
      expect(component.rocketState()).toBe('launch');

      tick(900); // Launch animation delay
      expect(completeSpy).toHaveBeenCalledTimes(1);

      discardPeriodicTasks();
    }));

    it('should count down from a custom duration > 5 using valid pulse classes and delay launch until 0', fakeAsync(() => {
      const fixture = TestBed.createComponent(FocusModeCountdownComponent);
      fixture.componentRef.setInput('duration', 8);
      const customComponent = fixture.componentInstance;
      const completeSpy = spyOn(customComponent.countdownComplete, 'emit');

      fixture.detectChanges();

      expect(customComponent.countdownValue()).toBe(8);
      expect(customComponent.rocketState()).toBe('pulse-2');

      tick(1000);
      expect(customComponent.countdownValue()).toBe(7);
      expect(customComponent.rocketState()).toBe('pulse-1');

      tick(1000);
      expect(customComponent.countdownValue()).toBe(6);
      expect(customComponent.rocketState()).toBe('pulse-2');

      tick(1000);
      expect(customComponent.countdownValue()).toBe(5);
      expect(customComponent.rocketState()).toBe('pulse-5');

      tick(4000);
      expect(customComponent.countdownValue()).toBe(1);
      expect(customComponent.rocketState()).toBe('pulse-1');
      expect(completeSpy).not.toHaveBeenCalled();

      tick(1000);
      expect(customComponent.countdownValue()).toBe(0);
      expect(customComponent.rocketState()).toBe('launch');
      expect(completeSpy).not.toHaveBeenCalled();

      tick(900);
      expect(completeSpy).toHaveBeenCalledTimes(1);

      fixture.destroy();
      discardPeriodicTasks();
    }));

    it('should clamp out-of-range duration inputs to [1, 60]', fakeAsync(() => {
      const lowFixture = TestBed.createComponent(FocusModeCountdownComponent);
      lowFixture.componentRef.setInput('duration', 0);
      const lowCompleteSpy = spyOn(
        lowFixture.componentInstance.countdownComplete,
        'emit',
      );
      lowFixture.detectChanges();
      expect(lowFixture.componentInstance.countdownValue()).toBe(1);
      expect(lowFixture.componentInstance.rocketState()).toBe('pulse-1');
      expect(lowCompleteSpy).not.toHaveBeenCalled();
      tick(1000);
      expect(lowFixture.componentInstance.countdownValue()).toBe(0);
      expect(lowFixture.componentInstance.rocketState()).toBe('launch');
      expect(lowCompleteSpy).not.toHaveBeenCalled();
      tick(899);
      expect(lowCompleteSpy).not.toHaveBeenCalled();
      tick(1);
      expect(lowCompleteSpy).toHaveBeenCalledTimes(1);
      lowFixture.destroy();

      const highFixture = TestBed.createComponent(FocusModeCountdownComponent);
      highFixture.componentRef.setInput('duration', 99);
      const highCompleteSpy = spyOn(
        highFixture.componentInstance.countdownComplete,
        'emit',
      );
      highFixture.detectChanges();
      expect(highFixture.componentInstance.countdownValue()).toBe(60);
      expect(highFixture.componentInstance.rocketState()).toBe('pulse-2');
      expect(highCompleteSpy).not.toHaveBeenCalled();
      tick(60000);
      expect(highFixture.componentInstance.countdownValue()).toBe(0);
      expect(highFixture.componentInstance.rocketState()).toBe('launch');
      expect(highCompleteSpy).not.toHaveBeenCalled();
      tick(899);
      expect(highCompleteSpy).not.toHaveBeenCalled();
      tick(1);
      expect(highCompleteSpy).toHaveBeenCalledTimes(1);
      highFixture.destroy();
      discardPeriodicTasks();
    }));
  });
});
