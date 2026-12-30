import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideTranslateService } from '@ngx-translate/core';
import { StateSnapshotService } from '../../../op-log/backup/state-snapshot.service';
import { T } from '../../../t.const';
import { isBigLoss, SyncFirstChoiceComponent } from './sync-first-choice.component';

const withTasks = (count: number): unknown => ({
  task: { ids: Array.from({ length: count }, (_, i) => `t${i}`) },
});

describe('isBigLoss', () => {
  it('always warns before replacing the account, whose tasks are not counted', () => {
    expect(isBigLoss('USE_LOCAL', 0)).toBe(true);
  });

  it('warns before using the account only when this device has 10 or more tasks', () => {
    expect(isBigLoss('USE_REMOTE', 9)).toBe(false);
    expect(isBigLoss('USE_REMOTE', 10)).toBe(true);
  });

  it('warns before using the account only when this device has at least twice its tasks', () => {
    expect(isBigLoss('USE_REMOTE', 12, 3000)).toBe(false);
    expect(isBigLoss('USE_REMOTE', 19, 10)).toBe(false);
    expect(isBigLoss('USE_REMOTE', 20, 10)).toBe(true);
    expect(isBigLoss('USE_REMOTE', 9, 1)).toBe(false);
  });

  it('still warns before replacing an account that looks small, since its count can miss tasks', () => {
    expect(isBigLoss('USE_LOCAL', 500, 1)).toBe(true);
  });

  it('warns about any task of a device that synced elsewhere', () => {
    expect(isBigLoss('USE_REMOTE', 1, 3000, true)).toBe(true);
    expect(isBigLoss('USE_REMOTE', 0, 3000, true)).toBe(false);
  });
});

describe('SyncFirstChoiceComponent', () => {
  let snapshot: jasmine.SpyObj<StateSnapshotService>;

  const render = async (
    taskCount: number,
    accountTaskCount?: number,
    hasSyncedElsewhere = false,
  ): Promise<ComponentFixture<SyncFirstChoiceComponent>> => {
    snapshot.getStateSnapshotAsync.and.resolveTo(withTasks(taskCount) as never);
    const fixture = TestBed.createComponent(SyncFirstChoiceComponent);
    fixture.componentRef.setInput('accountTaskCount', accountTaskCount);
    fixture.componentRef.setInput('hasSyncedElsewhere', hasSyncedElsewhere);
    await fixture.whenStable();
    fixture.detectChanges();
    return fixture;
  };
  const text = (f: ComponentFixture<unknown>, sel: string): string =>
    (f.nativeElement as HTMLElement).querySelector(sel)?.textContent ?? '';
  const submitBtn = (f: ComponentFixture<unknown>): HTMLButtonElement =>
    (f.nativeElement as HTMLElement).querySelector('.e2e-first-sync-submit')!;
  const pick = (f: ComponentFixture<unknown>, sel: string): void => {
    (f.nativeElement as HTMLElement).querySelector<HTMLElement>(`${sel} input`)!.click();
    f.detectChanges();
  };

  beforeEach(async () => {
    snapshot = jasmine.createSpyObj('StateSnapshotService', [
      'getStateSnapshotAsync',
      'getStateSnapshot',
    ]);
    await TestBed.configureTestingModule({
      imports: [SyncFirstChoiceComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        { provide: StateSnapshotService, useValue: snapshot },
      ],
    }).compileComponents();
  });

  it("preselects the account's tasks when this device has few, and continues with one click", async () => {
    const fixture = await render(4);
    const emitted: unknown[] = [];
    fixture.componentInstance.chosen.subscribe((c) => emitted.push(c));

    expect(fixture.componentInstance.taskCount()).toBe(4);
    expect(text(fixture, '.e2e-first-sync-use-account')).toContain(
      T.F.SYNC.D_FIRST_SYNC.RECOMMENDED,
    );
    expect(text(fixture, '.e2e-first-sync-warning')).toBe('');
    expect(text(fixture, '.e2e-first-sync-submit')).toContain(
      T.F.SYNC.D_FIRST_SYNC.CONTINUE,
    );

    submitBtn(fixture).click();
    expect(emitted).toEqual(['USE_REMOTE']);
  });

  it('recommends nothing to a device that synced elsewhere, and names a small loss (#12900)', async () => {
    const fixture = await render(4, 3000, true);

    expect(fixture.componentInstance.choice()).toBeNull();
    expect(submitBtn(fixture).disabled).toBe(true);
    expect(text(fixture, '.e2e-first-sync-use-account')).not.toContain(
      T.F.SYNC.D_FIRST_SYNC.RECOMMENDED,
    );

    pick(fixture, '.e2e-first-sync-use-account');

    expect(fixture.componentInstance.warningKey()).toBe(
      T.F.SYNC.D_FIRST_SYNC.WARN_REMOVE_SYNCED_TASKS,
    );
    expect(text(fixture, '.e2e-first-sync-warning')).not.toBe('');
    expect(text(fixture, '.e2e-first-sync-submit')).toContain(
      T.F.SYNC.D_FIRST_SYNC.REMOVE_DEVICE_TASKS,
    );
  });

  it('warns in place before replacing the account', async () => {
    const fixture = await render(4);
    const emitted: unknown[] = [];
    fixture.componentInstance.chosen.subscribe((c) => emitted.push(c));

    pick(fixture, '.e2e-first-sync-replace-account');

    expect(text(fixture, '.e2e-first-sync-warning')).not.toBe('');
    expect(text(fixture, '.e2e-first-sync-submit')).toContain(
      T.F.SYNC.D_FIRST_SYNC.REMOVE_ACCOUNT_TASKS,
    );
    submitBtn(fixture).click();
    expect(emitted).toEqual(['USE_LOCAL']);
  });

  it('preselects nothing when this device has many tasks, and names the loss', async () => {
    const fixture = await render(380);

    expect(fixture.componentInstance.choice()).toBeNull();
    expect(submitBtn(fixture).disabled).toBe(true);

    pick(fixture, '.e2e-first-sync-use-account');

    expect(text(fixture, '.e2e-first-sync-warning')).not.toBe('');
    expect(text(fixture, '.e2e-first-sync-submit')).toContain(
      T.F.SYNC.D_FIRST_SYNC.REMOVE_DEVICE_TASKS,
    );
    expect(submitBtn(fixture).disabled).toBe(false);
  });

  it("preselects the account's tasks without a warning when the account has far more", async () => {
    const fixture = await render(380, 3000);

    expect(fixture.componentInstance.choice()).toBe('USE_REMOTE');
    expect(text(fixture, '.e2e-first-sync-warning')).toBe('');
    expect(text(fixture, '.e2e-first-sync-submit')).toContain(
      T.F.SYNC.D_FIRST_SYNC.CONTINUE,
    );
  });

  it('still counts the active tasks when the archives fail to load', async () => {
    snapshot.getStateSnapshot.and.returnValue(withTasks(3) as never);
    snapshot.getStateSnapshotAsync.and.rejectWith(new Error('idb'));
    const fixture = TestBed.createComponent(SyncFirstChoiceComponent);
    await fixture.whenStable();

    expect(fixture.componentInstance.taskCount()).toBe(3);
  });
});
