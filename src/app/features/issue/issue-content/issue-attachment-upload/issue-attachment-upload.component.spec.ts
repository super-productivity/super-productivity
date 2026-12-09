import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { SnackService } from '../../../../core/snack/snack.service';
import { PluginIssueProviderAdapterService } from '../../../../plugins/issue-provider/plugin-issue-provider-adapter.service';
import { PluginIssueProviderRegistryService } from '../../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { T } from '../../../../t.const';
import { TaskWithSubTasks } from '../../../tasks/task.model';
import { IssueData } from '../../issue.model';
import { IssueService } from '../../issue.service';
import { IssueAttachmentUploadComponent } from './issue-attachment-upload.component';

const task = (issueId: string): TaskWithSubTasks =>
  ({
    id: `task-${issueId}`,
    issueId,
    issueProviderId: 'provider-1',
    issueType: 'OPEN_PROJECT',
    subTasks: [],
  }) as unknown as TaskWithSubTasks;

const fileEvent = (file: File | undefined): { event: Event; input: HTMLInputElement } => {
  const input = document.createElement('input');
  input.type = 'file';
  Object.defineProperty(input, 'files', { value: file ? [file] : [] });
  return { event: { target: input } as unknown as Event, input };
};

describe('IssueAttachmentUploadComponent', () => {
  let fixture: ComponentFixture<IssueAttachmentUploadComponent>;
  let component: IssueAttachmentUploadComponent;
  let adapter: jasmine.SpyObj<PluginIssueProviderAdapterService>;
  let issueService: jasmine.SpyObj<IssueService>;
  let snackService: jasmine.SpyObj<SnackService>;

  const isUploading = (): boolean =>
    (component as unknown as { isUploading: () => boolean }).isUploading();

  beforeEach(() => {
    adapter = jasmine.createSpyObj('PluginIssueProviderAdapterService', [
      'uploadAttachment',
      'getById',
    ]);
    issueService = jasmine.createSpyObj('IssueService', ['emitIssueRefresh']);
    snackService = jasmine.createSpyObj('SnackService', ['open']);
    const registry = jasmine.createSpyObj('PluginIssueProviderRegistryService', [
      'getHumanReadableName',
    ]);
    registry.getHumanReadableName.and.returnValue('OpenProject');

    TestBed.configureTestingModule({
      imports: [IssueAttachmentUploadComponent],
      providers: [
        provideTranslateService(),
        { provide: PluginIssueProviderAdapterService, useValue: adapter },
        { provide: PluginIssueProviderRegistryService, useValue: registry },
        { provide: IssueService, useValue: issueService },
        { provide: SnackService, useValue: snackService },
      ],
    });
    fixture = TestBed.createComponent(IssueAttachmentUploadComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('task', task('1'));
    fixture.detectChanges();
  });

  it('uploads the file and shows the reloaded issue', async () => {
    const file = new File(['x'], 'a.txt');
    const reloaded = { id: '1' } as unknown as IssueData;
    adapter.uploadAttachment.and.resolveTo(undefined);
    adapter.getById.and.resolveTo(reloaded);
    const { event, input } = fileEvent(file);

    await component.onFileSelected(event);

    expect(adapter.uploadAttachment).toHaveBeenCalledWith('provider-1', '1', file);
    expect(issueService.emitIssueRefresh).toHaveBeenCalledWith(
      'provider-1',
      '1',
      reloaded,
    );
    expect(input.value).toBe('');
    expect(isUploading()).toBe(false);
  });

  it('sends the reloaded issue to the uploaded issue after another task was selected', async () => {
    let finishUpload!: () => void;
    adapter.uploadAttachment.and.returnValue(
      new Promise<void>((resolve) => (finishUpload = resolve)),
    );
    const reloaded = { id: '1' } as unknown as IssueData;
    adapter.getById.and.resolveTo(reloaded);

    const upload = component.onFileSelected(fileEvent(new File(['x'], 'a.txt')).event);
    expect(isUploading()).toBe(true);

    fixture.componentRef.setInput('task', task('2'));
    // the panel now shows task 2, which is not uploading
    expect(isUploading()).toBe(false);

    finishUpload();
    await upload;

    expect(adapter.getById).toHaveBeenCalledWith('1', 'provider-1');
    expect(issueService.emitIssueRefresh).toHaveBeenCalledOnceWith(
      'provider-1',
      '1',
      reloaded,
    );
  });

  it('shows an error and ends the upload when it fails', async () => {
    adapter.uploadAttachment.and.rejectWith(new Error('413'));
    const { event, input } = fileEvent(new File(['x'], 'a.txt'));

    await component.onFileSelected(event);

    expect(snackService.open).toHaveBeenCalledWith(
      jasmine.objectContaining({ type: 'ERROR', msg: T.F.ISSUE.S.ERR_GENERIC }),
    );
    expect(issueService.emitIssueRefresh).not.toHaveBeenCalled();
    expect(input.value).toBe('');
    expect(isUploading()).toBe(false);
  });

  it('does nothing when no file was picked', async () => {
    await component.onFileSelected(fileEvent(undefined).event);
    expect(adapter.uploadAttachment).not.toHaveBeenCalled();
  });
});
