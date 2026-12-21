import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { DateService } from '../../../core/date/date.service';
import { selectAllTags } from '../../tag/store/tag.reducer';
import { DEFAULT_TAG } from '../../tag/tag.const';
import { Tag } from '../../tag/tag.model';
import { DEFAULT_TASK, Task } from '../task.model';
import { TasksByTagComponent } from './tasks-by-tag.component';

const DAY = '2026-10-14';
const tag = (id: string, title: string): Tag => ({ ...DEFAULT_TAG, id, title });
const task = (id: string, tagIds: string[], msOnDay: number): Task =>
  ({
    ...DEFAULT_TASK,
    id,
    projectId: 'p',
    tagIds,
    timeSpentOnDay: msOnDay ? { [DAY]: msOnDay } : {},
  }) as Task;

describe('TasksByTagComponent', () => {
  let fixture: ComponentFixture<TasksByTagComponent>;

  const render = (tasks: Task[]): HTMLElement => {
    fixture = TestBed.createComponent(TasksByTagComponent);
    fixture.componentRef.setInput('dayStr', DAY);
    fixture.componentRef.setInput('flatTasks', tasks);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [TasksByTagComponent],
      providers: [
        provideTranslateService(),
        provideMockStore({
          selectors: [
            {
              selector: selectAllTags,
              value: [tag('a', 'Admin'), tag('d', 'Deep work'), tag('e', 'Email')],
            },
          ],
        }),
        { provide: DateService, useValue: { todayStr: () => DAY } },
      ],
    }).compileComponents();
  });

  it('lists only tags with time on the day, most time first', () => {
    const el = render([
      task('t1', ['a'], 10 * 60 * 1000),
      task('t2', ['d'], 2 * 60 * 60 * 1000),
      task('t3', ['e'], 0),
    ]);

    const titles = Array.from(el.querySelectorAll('.tag-time .tag-title')).map((t) =>
      t.textContent?.trim(),
    );
    expect(titles).toEqual(['Deep work', 'Admin']);
  });

  it('renders nothing when no tag has time on the day', () => {
    const el = render([task('t1', ['a'], 0), task('t2', ['d'], 0)]);

    expect(el.querySelector('.by-tag')).toBeNull();
  });
});
