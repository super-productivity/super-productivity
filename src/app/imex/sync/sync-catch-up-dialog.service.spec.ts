import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { Subject } from 'rxjs';
import {
  SYNC_CATCH_UP_DIALOG_ID,
  SyncCatchUpProgressService,
} from '../../op-log/sync/sync-catch-up-progress.service';
import { DialogSyncCatchUpComponent } from './dialog-sync-catch-up/dialog-sync-catch-up.component';
import { SyncBusyService } from './sync-busy.service';
import { SyncCatchUpDialogService } from './sync-catch-up-dialog.service';

describe('SyncCatchUpDialogService', () => {
  let progress: SyncCatchUpProgressService;
  let isBusy$: Subject<boolean>;
  let afterClosed$: Subject<void>;
  let dialogRef: { close: jasmine.Spy; afterClosed: () => Subject<void> };
  let matDialog: { open: jasmine.Spy };

  beforeEach(() => {
    isBusy$ = new Subject<boolean>();
    afterClosed$ = new Subject<void>();
    dialogRef = {
      close: jasmine.createSpy('close').and.callFake(() => afterClosed$.next()),
      afterClosed: () => afterClosed$,
    };
    matDialog = { open: jasmine.createSpy('open').and.returnValue(dialogRef) };
    TestBed.configureTestingModule({
      providers: [
        { provide: MatDialog, useValue: matDialog },
        { provide: SyncBusyService, useValue: { isBusy$ } },
      ],
    });
    progress = TestBed.inject(SyncCatchUpProgressService);
    TestBed.inject(SyncCatchUpDialogService).init();
    TestBed.tick();
  });

  const report = (changeCount: number): void => {
    progress.begin(changeCount);
    TestBed.tick();
  };

  it('opens once for a large download and closes when sync goes idle', () => {
    report(69000);
    report(69000);
    expect(matDialog.open).toHaveBeenCalledOnceWith(DialogSyncCatchUpComponent, {
      id: SYNC_CATCH_UP_DIALOG_ID,
      data: { changeCount: 69000 },
    });

    isBusy$.next(true);
    TestBed.tick();
    expect(dialogRef.close).not.toHaveBeenCalled();

    isBusy$.next(false);
    TestBed.tick();
    expect(dialogRef.close).toHaveBeenCalledTimes(1);
  });

  it('does not open for a small download', () => {
    report(100);
    expect(matDialog.open).not.toHaveBeenCalled();
  });

  it('opens again for the next large download after the user closed it', () => {
    report(69000);
    afterClosed$.next();
    isBusy$.next(false);
    TestBed.tick();

    report(8000);
    expect(matDialog.open).toHaveBeenCalledTimes(2);
  });
});
