import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MatBottomSheet } from '@angular/material/bottom-sheet';
import { of } from 'rxjs';
import { WorkContextAppearanceService } from './work-context-appearance.service';
import { WorkContextAppearanceComponent } from './work-context-appearance.component';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { provideTranslateService } from '@ngx-translate/core';

describe('WorkContextAppearanceService', () => {
  let matDialog: jasmine.SpyObj<MatDialog>;
  let bottomSheet: jasmine.SpyObj<MatBottomSheet>;
  const data = { contextId: 'p1', isProject: true };

  const setup = (isXs: boolean): WorkContextAppearanceService => {
    matDialog = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    matDialog.open.and.returnValue({ afterClosed: () => of(undefined) } as never);
    bottomSheet = jasmine.createSpyObj<MatBottomSheet>('MatBottomSheet', ['open']);
    bottomSheet.open.and.returnValue({ afterDismissed: () => of(undefined) } as never);
    TestBed.configureTestingModule({
      providers: [
        { provide: MatDialog, useValue: matDialog },
        { provide: MatBottomSheet, useValue: bottomSheet },
        { provide: LayoutService, useValue: { isXs: signal(isXs) } },
        provideTranslateService(),
      ],
    });
    return TestBed.inject(WorkContextAppearanceService);
  };

  it('should open a dialog on larger screens', async () => {
    await setup(false).open(data);

    expect(matDialog.open as jasmine.Spy).toHaveBeenCalledWith(
      WorkContextAppearanceComponent,
      jasmine.objectContaining({ data, ariaLabel: 'MH.APPEARANCE' }),
    );
    expect(bottomSheet.open).not.toHaveBeenCalled();
  });

  it('should open a bottom sheet on phones', async () => {
    await setup(true).open(data);

    expect(bottomSheet.open as jasmine.Spy).toHaveBeenCalledWith(
      WorkContextAppearanceComponent,
      jasmine.objectContaining({ data, ariaLabel: 'MH.APPEARANCE' }),
    );
    expect(matDialog.open).not.toHaveBeenCalled();
  });
});
