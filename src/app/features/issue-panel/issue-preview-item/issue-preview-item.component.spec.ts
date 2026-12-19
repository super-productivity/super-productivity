import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideTranslateService } from '@ngx-translate/core';
import { IssuePreviewItemComponent } from './issue-preview-item.component';
import { IssueService } from '../../issue/issue.service';
import { SearchResultItem } from '../../issue/issue.model';
import { T } from '../../../t.const';

describe('IssuePreviewItemComponent', () => {
  let fixture: ComponentFixture<IssuePreviewItemComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [IssuePreviewItemComponent],
      providers: [
        provideTranslateService(),
        {
          provide: IssueService,
          useValue: jasmine.createSpyObj('IssueService', ['issueLink']),
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(IssuePreviewItemComponent);
    fixture.componentRef.setInput('issueProviderId', 'provider-1');
    fixture.componentRef.setInput('itemData', {
      title: 'Some issue',
      issueType: 'GITHUB',
      issueData: { id: 1, state: 'open' },
    } as unknown as SearchResultItem);
    fixture.detectChanges();
  });

  it('gives its icon-only buttons an accessible name', () => {
    const buttons = Array.from<HTMLButtonElement>(
      fixture.nativeElement.querySelectorAll('button'),
    );

    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual([
      T.F.ISSUE_PANEL.IMPORT_TASK,
      T.F.ISSUE_PANEL.OPEN_ORIGINAL_TASK,
    ]);
  });
});
