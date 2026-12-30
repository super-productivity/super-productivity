import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { of } from 'rxjs';
import { IssueProviderService } from './issue-provider.service';
import { selectAllTasks } from '../tasks/store/task.selectors';
import { Task } from '../tasks/task.model';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';

describe('IssueProviderService.confirmAndDelete', () => {
  let service: IssueProviderService;
  let store: MockStore;
  let dialogSpy: jasmine.SpyObj<MatDialog>;

  const answerDialog = (isConfirm: boolean): void => {
    dialogSpy.open.and.returnValue({
      afterClosed: () => of(isConfirm),
    } as ReturnType<MatDialog['open']>);
  };

  beforeEach(() => {
    dialogSpy = jasmine.createSpyObj<MatDialog>('MatDialog', ['open']);
    TestBed.configureTestingModule({
      providers: [provideMockStore(), { provide: MatDialog, useValue: dialogSpy }],
    });
    store = TestBed.inject(MockStore);
    store.overrideSelector(selectAllTasks, [
      { id: 't1', issueProviderId: 'ip-1' },
      { id: 't2', issueProviderId: 'ip-2' },
      { id: 't3', issueProviderId: 'ip-1' },
    ] as Task[]);
    spyOn(store, 'dispatch');
    service = TestBed.inject(IssueProviderService);
  });

  it('deletes the provider and unlinks only its tasks once confirmed', async () => {
    answerDialog(true);

    expect(await service.confirmAndDelete('ip-1')).toBe(true);
    expect(store.dispatch).toHaveBeenCalledOnceWith(
      TaskSharedActions.deleteIssueProvider({
        issueProviderId: 'ip-1',
        taskIdsToUnlink: ['t1', 't3'],
      }),
    );
  });

  it('changes nothing when cancelled', async () => {
    answerDialog(false);

    expect(await service.confirmAndDelete('ip-1')).toBe(false);
    expect(store.dispatch).not.toHaveBeenCalled();
  });
});
