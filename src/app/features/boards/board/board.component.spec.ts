import { ComponentFixture, TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import {
  TranslateLoader,
  TranslateModule,
  TranslateNoOpLoader,
} from '@ngx-translate/core';
import { of } from 'rxjs';
import { Store } from '@ngrx/store';
import { MatDialog } from '@angular/material/dialog';
import { signal } from '@angular/core';
import { BoardComponent } from './board.component';
import { BoardPanelComponent } from '../board-panel/board-panel.component';
import { DEFAULT_BOARDS, EISENHOWER_MATRIX_BOARD_ID } from '../boards.const';
import { BoardCfg } from '../boards.model';
import { selectAllTagIds } from '../../tag/store/tag.reducer';
import { IMPORTANT_TAG, IN_PROGRESS_TAG, URGENT_TAG } from '../../tag/tag.const';
import { TaskService } from '../../tasks/task.service';
import {
  selectAllTasksInActiveProjects,
  selectTaskById,
} from '../../tasks/store/task.selectors';
import { selectUnarchivedProjects } from '../../project/store/project.selectors';

describe('BoardComponent', () => {
  let fixture: ComponentFixture<BoardComponent>;

  const setup = async (boardCfg: BoardCfg): Promise<void> => {
    const storeMock = {
      select: (selectorFn: unknown) => {
        if (selectorFn === selectAllTagIds) {
          return of([IMPORTANT_TAG.id, IN_PROGRESS_TAG.id, URGENT_TAG.id]);
        }
        if (selectorFn === selectAllTasksInActiveProjects) {
          return of([]);
        }
        if (selectorFn === selectUnarchivedProjects) {
          return of([]);
        }
        if (selectorFn === selectTaskById) {
          return of(null);
        }
        return of([]);
      },
      dispatch: jasmine.createSpy('dispatch'),
    };

    await TestBed.configureTestingModule({
      imports: [
        BoardComponent,
        TranslateModule.forRoot({
          loader: { provide: TranslateLoader, useClass: TranslateNoOpLoader },
        }),
      ],
      providers: [
        { provide: Store, useValue: storeMock },
        { provide: TaskService, useValue: { currentTaskId: signal(null) } },
        {
          provide: MatDialog,
          useValue: jasmine.createSpyObj<MatDialog>('MatDialog', ['open']),
        },
      ],
    })
      .overrideComponent(BoardPanelComponent, {
        set: { template: '' },
      })
      .compileComponents();

    fixture = TestBed.createComponent(BoardComponent);
    fixture.componentRef.setInput('boardCfg', boardCfg);
    fixture.detectChanges();
  };

  it('shows deadline dates for default Eisenhower Matrix panels', async () => {
    const boardCfg = DEFAULT_BOARDS.find(
      (board) => board.id === EISENHOWER_MATRIX_BOARD_ID,
    )!;
    await setup(boardCfg);

    const panel = fixture.debugElement.query(By.directive(BoardPanelComponent));
    expect(panel.componentInstance.isShowDeadlineDate()).toBe(true);
  });

  it('keeps scheduled-date badges for non-Eisenhower boards', async () => {
    const boardCfg = DEFAULT_BOARDS.find(
      (board) => board.id !== EISENHOWER_MATRIX_BOARD_ID,
    )!;
    await setup(boardCfg);

    const panel = fixture.debugElement.query(By.directive(BoardPanelComponent));
    expect(panel.componentInstance.isShowDeadlineDate()).toBe(false);
  });
});
