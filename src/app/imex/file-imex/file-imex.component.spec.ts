import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { provideHttpClient, withXhr } from '@angular/common/http';
import { MatDialog } from '@angular/material/dialog';
import { ActivatedRoute, Router } from '@angular/router';
import { of } from 'rxjs';
import { provideTranslateService } from '@ngx-translate/core';

import { FileImexComponent } from './file-imex.component';
import { SnackService } from '../../core/snack/snack.service';
import { BackupService } from '../../op-log/backup/backup.service';
import { LocalDraftService } from '../../core/draft/local-draft.service';
import { T } from '../../t.const';
import { BackupRepairFailedError } from '../../op-log/core/errors/sync-errors';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { ConfirmUrlImportDialogComponent } from '../dialog-confirm-url-import/dialog-confirm-url-import.component';
import { DialogImportFromUrlComponent } from '../dialog-import-from-url/dialog-import-from-url.component';
import { createAppDataCompleteMock } from '../../util/app-data-mock';
import { ImportEncryptionHandlerService } from '../sync/import-encryption-handler.service';
import { PluginService } from '../../plugins/plugin.service';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../util/dialog-auto-focus';
import { DialogBackupsListComponent } from '../local-backup/dialog-backups-list/dialog-backups-list.component';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';

describe('FileImexComponent', () => {
  let component: FileImexComponent;
  let fixture: ComponentFixture<FileImexComponent>;
  let mockSnackService: jasmine.SpyObj<SnackService>;
  let mockRouter: jasmine.SpyObj<Router>;
  let mockBackupService: jasmine.SpyObj<BackupService>;
  let mockLocalDraftService: jasmine.SpyObj<LocalDraftService>;
  let mockActivatedRoute: any;
  let mockMatDialog: jasmine.SpyObj<MatDialog>;
  let httpTestingController: HttpTestingController;

  const mockAppData = createAppDataCompleteMock();

  beforeEach(async () => {
    // Alert is already mocked globally, just reset the spy
    if ((window.alert as jasmine.Spy).calls) {
      (window.alert as jasmine.Spy).calls.reset();
    }

    const snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);
    const routerSpy = jasmine.createSpyObj('Router', ['navigate']);
    const backupServiceSpy = jasmine.createSpyObj('BackupService', [
      'importCompleteBackup',
      'loadCompleteBackup',
    ]);
    backupServiceSpy.loadCompleteBackup.and.returnValue(Promise.resolve(mockAppData));
    const localDraftServiceSpy = jasmine.createSpyObj('LocalDraftService', [
      'deleteAllDrafts',
    ]);
    const matDialogSpy = jasmine.createSpyObj('MatDialog', ['open']);
    const importEncryptionHandlerSpy = jasmine.createSpyObj(
      'ImportEncryptionHandlerService',
      ['checkEncryptionStateChange', 'handleImportEncryptionIfNeeded'],
    );
    importEncryptionHandlerSpy.checkEncryptionStateChange.and.returnValue(
      Promise.resolve({ willChange: false }),
    );
    const pluginServiceSpy = jasmine.createSpyObj('PluginService', [
      'isInitialized',
      'initializePlugins',
      'activatePlugin',
    ]);
    pluginServiceSpy.isInitialized.and.returnValue(true);
    pluginServiceSpy.activatePlugin.and.returnValue(Promise.resolve(null));
    importEncryptionHandlerSpy.handleImportEncryptionIfNeeded.and.returnValue(
      Promise.resolve(null),
    );

    mockActivatedRoute = {
      queryParams: of({}),
    };

    routerSpy.navigate.and.returnValue(Promise.resolve(true));
    backupServiceSpy.importCompleteBackup.and.returnValue(Promise.resolve());
    matDialogSpy.open.and.returnValue({
      afterClosed: jasmine.createSpy().and.returnValue(of(false)),
    } as any);

    await TestBed.configureTestingModule({
      imports: [FileImexComponent],
      providers: [
        provideTranslateService(),
        provideHttpClient(withXhr()),
        provideHttpClientTesting(),
        { provide: SnackService, useValue: snackServiceSpy },
        { provide: Router, useValue: routerSpy },
        { provide: BackupService, useValue: backupServiceSpy },
        { provide: LocalDraftService, useValue: localDraftServiceSpy },
        { provide: ActivatedRoute, useValue: mockActivatedRoute },
        { provide: MatDialog, useValue: matDialogSpy },
        { provide: ImportEncryptionHandlerService, useValue: importEncryptionHandlerSpy },
        { provide: PluginService, useValue: pluginServiceSpy },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(FileImexComponent);
    component = fixture.componentInstance;
    mockSnackService = TestBed.inject(SnackService) as jasmine.SpyObj<SnackService>;
    mockRouter = TestBed.inject(Router) as jasmine.SpyObj<Router>;
    mockBackupService = TestBed.inject(BackupService) as jasmine.SpyObj<BackupService>;
    mockLocalDraftService = TestBed.inject(
      LocalDraftService,
    ) as jasmine.SpyObj<LocalDraftService>;
    mockMatDialog = TestBed.inject(MatDialog) as jasmine.SpyObj<MatDialog>;
    httpTestingController = TestBed.inject(HttpTestingController);
  });

  describe('ngOnInit', () => {
    it('should handle importFromUrl query parameter', async () => {
      const mockUrl = 'https://example.com/backup.json';
      mockActivatedRoute.queryParams = of({ importFromUrl: mockUrl });

      const dialogRefSpy = {
        afterClosed: jasmine.createSpy().and.returnValue(of(true)),
      };
      mockMatDialog.open.and.returnValue(dialogRefSpy as any);

      spyOn(component, 'importFromUrlHandler');

      component.ngOnInit();

      // Allow async operations to complete
      await fixture.whenStable();

      expect(mockRouter.navigate).toHaveBeenCalledWith([], {
        relativeTo: mockActivatedRoute,
        queryParams: { importFromUrl: null },
        queryParamsHandling: 'merge',
        replaceUrl: true,
      });

      expect(mockMatDialog.open).toHaveBeenCalledWith(ConfirmUrlImportDialogComponent, {
        data: { domain: 'example.com' },
      });

      expect(component.importFromUrlHandler).toHaveBeenCalledWith(
        'https://example.com/backup.json',
      );
    });

    it('should handle malformed URL in importFromUrl parameter', async () => {
      const malformedUrl = '%invalid%url%';
      mockActivatedRoute.queryParams = of({ importFromUrl: malformedUrl });

      component.ngOnInit();

      // Allow async operations to complete
      await fixture.whenStable();

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_IMPORT_FROM_URL_ERR_DECODE,
      });
    });

    it('should do nothing when no importFromUrl parameter', async () => {
      mockActivatedRoute.queryParams = of({});

      component.ngOnInit();

      // Allow async operations to complete
      await fixture.whenStable();

      expect(mockRouter.navigate).not.toHaveBeenCalled();
      expect(mockMatDialog.open).not.toHaveBeenCalled();
    });
  });

  describe('handleFileInput', () => {
    let mockFileReader: any;
    let mockFile: any;
    let mockEvent: any;
    let mockFileInputElement: any;

    beforeEach(() => {
      mockFileReader = {
        readAsText: jasmine.createSpy(),
        onload: null,
        result: '{"mocked": "data"}',
      };

      spyOn(window as any, 'FileReader').and.returnValue(mockFileReader);

      mockFile = new File(['test content'], 'test.json', { type: 'application/json' });

      mockFileInputElement = {
        value: 'some-file.json',
        nativeElement: {
          value: 'some-file.json',
          type: 'file',
        },
      };

      spyOn(component, 'fileInputRef' as any).and.returnValue(mockFileInputElement);
      spyOn(component, '_processAndImportData' as any).and.returnValue(Promise.resolve());

      mockEvent = {
        target: {
          files: {
            item: jasmine.createSpy().and.returnValue(mockFile),
          },
        },
      };
    });

    it('should process file when file is selected', async () => {
      await component.handleFileInput(mockEvent);

      expect(mockFileReader.readAsText).toHaveBeenCalledWith(mockFile);

      mockFileReader.onload();

      expect(component['_processAndImportData']).toHaveBeenCalledWith(
        '{"mocked": "data"}',
      );
    });

    it('should return early when no file is selected', async () => {
      mockEvent.target.files.item.and.returnValue(null);

      await component.handleFileInput(mockEvent);

      expect(mockFileReader.readAsText).not.toHaveBeenCalled();
      expect(component['_processAndImportData']).not.toHaveBeenCalled();
    });

    it('should set up file reader properly', async () => {
      await component.handleFileInput(mockEvent);

      expect(mockFileReader.readAsText).toHaveBeenCalledWith(mockFile);
      expect(mockFileReader.onload).toBeDefined();
    });
  });

  describe('importFromUrlHandler', () => {
    beforeEach(() => {
      spyOn(component, '_processAndImportData' as any).and.returnValue(Promise.resolve());
    });

    afterEach(() => {
      httpTestingController.verify();
    });

    it('should import data from valid URL', async () => {
      const testUrl = 'https://example.com/backup.json';
      const mockData = '{"imported": "data"}';

      const promise = component.importFromUrlHandler(testUrl);

      const req = httpTestingController.expectOne(testUrl);
      expect(req.request.method).toBe('GET');
      expect(req.request.headers.get('Accept')).toBe('application/json');

      req.flush(mockData);
      await promise;

      expect(component['_processAndImportData']).toHaveBeenCalledWith(mockData);
    });

    it('should handle empty URL', async () => {
      await component.importFromUrlHandler('');

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_INVALID_URL,
      });
      httpTestingController.expectNone(() => true);
    });

    it('should handle HTTP error responses', async () => {
      const testUrl = 'https://example.com/backup.json';

      const promise = component.importFromUrlHandler(testUrl);

      const req = httpTestingController.expectOne(testUrl);
      req.flush('Not Found', { status: 404, statusText: 'Not Found' });

      await promise;

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_NETWORK,
      });
    });

    it('should handle network errors', async () => {
      const testUrl = 'https://example.com/backup.json';

      const promise = component.importFromUrlHandler(testUrl);

      const req = httpTestingController.expectOne(testUrl);
      req.error(new ErrorEvent('Network error'));

      await promise;

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_NETWORK,
      });
    });
  });

  describe('openUrlImportDialog', () => {
    it('should open dialog and call importFromUrlHandler when URL is provided', () => {
      const dialogRefSpy = {
        afterClosed: jasmine
          .createSpy()
          .and.returnValue(of('https://example.com/backup.json')),
      };
      mockMatDialog.open.and.returnValue(dialogRefSpy as any);
      spyOn(component, 'importFromUrlHandler');

      component.openUrlImportDialog();

      expect(mockMatDialog.open).toHaveBeenCalledWith(DialogImportFromUrlComponent, {
        autoFocus: DIALOG_AUTO_FOCUS_TYPING,
        width: '500px',
      });
      expect(component.importFromUrlHandler).toHaveBeenCalledWith(
        'https://example.com/backup.json',
      );
    });

    it('should not call importFromUrlHandler when dialog is cancelled', () => {
      const dialogRefSpy = {
        afterClosed: jasmine.createSpy().and.returnValue(of(undefined)),
      };
      mockMatDialog.open.and.returnValue(dialogRefSpy as any);
      spyOn(component, 'importFromUrlHandler');

      component.openUrlImportDialog();

      expect(component.importFromUrlHandler).not.toHaveBeenCalled();
    });
  });

  describe('_processAndImportData', () => {
    it('should process valid JSON data', async () => {
      const validData = JSON.stringify(mockAppData);

      await component['_processAndImportData'](validData);

      expect(mockRouter.navigate).toHaveBeenCalledWith([`tag/${TODAY_TAG.id}/tasks`]);
      // importCompleteBackup is called with:
      // data, isSkipLegacyWarnings=false, isSkipReload=true, isForceConflict=true
      expect(mockBackupService.importCompleteBackup).toHaveBeenCalledWith(
        jasmine.any(Object),
        false,
        true,
        true,
      );
      // The import replaced the notes wholesale, so every draft's
      // baseContent now refers to content that no longer exists.
      expect(mockLocalDraftService.deleteAllDrafts).toHaveBeenCalledTimes(1);
    });

    it('should not clear drafts when the data is invalid and no import happens', async () => {
      await component['_processAndImportData']('{ invalid json');

      expect(mockLocalDraftService.deleteAllDrafts).not.toHaveBeenCalled();
    });

    it('should handle invalid JSON data', async () => {
      const invalidData = '{ invalid json';

      await component['_processAndImportData'](invalidData);

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_INVALID_DATA,
      });
      expect(mockBackupService.importCompleteBackup).not.toHaveBeenCalled();
    });

    it('should handle V1 data format', async () => {
      const v1Data = JSON.stringify({ config: {}, tasks: [] });

      await component['_processAndImportData'](v1Data);

      expect(window.alert).toHaveBeenCalledWith(
        'V1 Data. Migration not supported any more.',
      );
      expect(mockBackupService.importCompleteBackup).not.toHaveBeenCalled();
    });

    it('should handle import errors', async () => {
      const validData = JSON.stringify(mockAppData);
      mockBackupService.importCompleteBackup.and.returnValue(
        Promise.reject(new Error('Import failed')),
      );

      await component['_processAndImportData'](validData);

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_IMPORT_FAILED,
      });
    });

    it('should explain an unrepairable backup instead of the generic error (#8279)', async () => {
      mockBackupService.importCompleteBackup.and.rejectWith(
        new BackupRepairFailedError(),
      );

      await component['_processAndImportData'](JSON.stringify(mockAppData));

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_IMPORT_UNREPAIRABLE,
      });
    });

    it('should handle null or undefined data', async () => {
      await component['_processAndImportData']('null');

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_INVALID_DATA,
      });
    });
  });

  describe('downloadBackup', () => {
    it('should load backup data', async () => {
      await component.downloadBackup();

      expect(mockBackupService.loadCompleteBackup).toHaveBeenCalled();
    });
  });

  describe('privacyAppDataDownload', () => {
    it('should load backup data for privacy export', async () => {
      await component.privacyAppDataDownload();

      expect(mockBackupService.loadCompleteBackup).toHaveBeenCalled();
    });
  });

  describe('layout', () => {
    // button text minus the icon ligature
    const labelsIn = (root: Element): string[] =>
      Array.from(root.querySelectorAll('h3, .mdc-button__label')).map((n) =>
        n.textContent!.trim(),
      );
    const groupLabels = (): string[][] => {
      fixture.detectChanges();
      const el = fixture.nativeElement as HTMLElement;
      return Array.from(el.querySelectorAll('section')).map(labelsIn);
    };

    it('lists the switching-app importers before backup & restore', () => {
      const [importers, backup] = groupLabels();
      expect(importers[0]).toBe('FILE_IMEX.GROUP_FROM_OTHER_APP');
      expect(importers).toContain('FILE_IMEX.IMPORT_FROM_TODOIST');
      expect(importers).toContain('FILE_IMEX.IMPORT_FROM_TICKTICK');
      expect(importers).toContain('FILE_IMEX.IMPORT_FROM_MS_TODO');
      expect(backup).toEqual([
        'FILE_IMEX.GROUP_BACKUP_RESTORE',
        'FILE_IMEX.EXPORT_DATA',
        'FILE_IMEX.IMPORT_FROM_FILE',
        'FILE_IMEX.OPEN_IMPORT_FROM_URL_DIALOG',
        'GCF.AUTO_BACKUPS.BROWSE',
      ]);
    });

    it('keeps the rare tools outside both groups', () => {
      const grouped = groupLabels().flat();
      const all = labelsIn(fixture.nativeElement as HTMLElement);
      expect(all).toContain('FILE_IMEX.BTN_COMPRESS_ARCHIVE');
      expect(all).toContain('FILE_IMEX.PRIVACY_EXPORT');
      expect(grouped).not.toContain('FILE_IMEX.BTN_COMPRESS_ARCHIVE');
      expect(grouped).not.toContain('FILE_IMEX.PRIVACY_EXPORT');
    });
  });

  describe('openMsTodoImport', () => {
    const openOn = async (isNative: boolean): Promise<void> => {
      (component as { IS_NATIVE_PLATFORM: boolean }).IS_NATIVE_PLATFORM = isNative;
      await component.openMsTodoImport();
    };

    it('says where to run the import in the Android and iOS apps', async () => {
      await openOn(true);

      expect(mockMatDialog.open).toHaveBeenCalledOnceWith(DialogConfirmComponent, {
        restoreFocus: true,
        data: {
          title: T.FILE_IMEX.IMPORT_FROM_MS_TODO,
          message: T.FILE_IMEX.MS_TODO_NOT_ON_MOBILE,
          hideCancelButton: true,
        },
      });
      expect(TestBed.inject(PluginService).activatePlugin).not.toHaveBeenCalled();
    });

    it('opens the importer everywhere else', async () => {
      await openOn(false);

      expect(TestBed.inject(PluginService).activatePlugin).toHaveBeenCalledOnceWith(
        'ms-todo-import',
        true,
      );
      expect(mockMatDialog.open).not.toHaveBeenCalled();
    });
  });

  describe('openBackupsList', () => {
    it('opens the backups list dialog', () => {
      component.openBackupsList();
      expect(mockMatDialog.open).toHaveBeenCalledWith(DialogBackupsListComponent, {
        restoreFocus: true,
      });
    });
  });
});
