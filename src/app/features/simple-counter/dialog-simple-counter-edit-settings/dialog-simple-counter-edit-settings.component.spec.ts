import { TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { DialogSimpleCounterEditSettingsComponent } from './dialog-simple-counter-edit-settings.component';
import { SimpleCounterService } from '../simple-counter.service';
import { DateService } from '../../../core/date/date.service';
import { SimpleCounterCopy, SimpleCounterType } from '../simple-counter.model';

describe('DialogSimpleCounterEditSettingsComponent avoid start marker', () => {
  const TODAY = '2026-01-29';
  const PAST_DAY = '2026-01-20';
  let simpleCounterService: jasmine.SpyObj<SimpleCounterService>;

  const createAndSave = (
    simpleCounter: Partial<SimpleCounterCopy>,
    edit?: Partial<SimpleCounterCopy>,
  ): void => {
    TestBed.configureTestingModule({
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: { simpleCounter } },
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close']),
        },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: SimpleCounterService, useValue: simpleCounterService },
        { provide: DateService, useValue: { todayStr: () => TODAY } },
      ],
    });
    const component = TestBed.runInInjectionContext(
      () => new DialogSimpleCounterEditSettingsComponent(),
    );
    Object.assign(component.model, edit);
    component.save();
  };

  const avoidCounter = (
    extra: Partial<SimpleCounterCopy>,
  ): Partial<SimpleCounterCopy> => ({
    title: 'No smoking',
    type: SimpleCounterType.ClickCounter,
    isEnabled: true,
    isTrackStreaks: true,
    streakDirection: 'avoid',
    streakMinValue: 1,
    countOnDay: {},
    ...extra,
  });

  beforeEach(() => {
    simpleCounterService = jasmine.createSpyObj('SimpleCounterService', [
      'addSimpleCounter',
      'updateSimpleCounter',
      'markAvoidStartIfEmpty',
    ]);
  });

  it('should add a new avoid habit with a 0 for today', () => {
    createAndSave(avoidCounter({}));
    const added = simpleCounterService.addSimpleCounter.calls.mostRecent().args[0];
    expect(added.countOnDay).toEqual({ [TODAY]: 0 });
  });

  it('should let the service check the live counter when an existing habit is avoid', () => {
    // the dialog's copy may be stale (opened before a slip), so the decision about
    // the start marker is left to the service, whatever the copy says
    createAndSave(avoidCounter({ id: 'sc1', countOnDay: { [PAST_DAY]: 2 } }));
    expect(simpleCounterService.updateSimpleCounter).toHaveBeenCalled();
    expect(simpleCounterService.markAvoidStartIfEmpty).toHaveBeenCalledWith('sc1');
  });

  it('should not add a marker for a build habit', () => {
    createAndSave(avoidCounter({ streakDirection: undefined }));
    const added = simpleCounterService.addSimpleCounter.calls.mostRecent().args[0];
    expect(added.countOnDay).toEqual({});
  });

  it('should save build explicitly when switching back from avoid', () => {
    createAndSave(avoidCounter({ id: 'sc1' }), { streakDirection: 'build' });
    const changes = simpleCounterService.updateSimpleCounter.calls.mostRecent().args[1];
    expect(changes.streakDirection).toBe('build');
    expect(simpleCounterService.markAvoidStartIfEmpty).not.toHaveBeenCalled();
  });
});
