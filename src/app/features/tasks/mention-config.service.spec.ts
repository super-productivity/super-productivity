import { TestBed } from '@angular/core/testing';
import { firstValueFrom, of } from 'rxjs';
import { MentionConfigService } from './mention-config.service';
import { GlobalConfigService } from '../config/global-config.service';
import { TagService } from '../tag/tag.service';
import { ProjectService } from '../project/project.service';
import { ShortSyntaxConfig } from '../config/global-config.model';
import { MentionConfig } from '../../ui/mentions/mention-config';
import { shortSyntax, UNSCHEDULE_PHRASE } from './short-syntax';
import { REPEAT_SUGGESTIONS } from './add-task-bar/add-task-bar.const';
import { getDbDateStr } from '../../util/get-db-date-str';
import { Project } from '../project/project.model';

const ALL_ENABLED: ShortSyntaxConfig = {
  isEnableTag: true,
  isEnableDue: true,
  isEnableDeadline: true,
  isEnableProject: true,
};

const titlesFor = (cfg: MentionConfig, triggerChar: string): string[] =>
  (cfg.mentions ?? [])
    .find((m) => m.triggerChar === triggerChar)!
    .items!.map((item) => (item as { title: string }).title);

describe('MentionConfigService', () => {
  let service: MentionConfigService;

  // Friday morning, so weekday and time-of-day suggestions resolve both
  // later today and on later days.
  const NOW = new Date(2026, 9, 2, 10, 0, 0);
  const TODAY_STR = getDbDateStr(NOW);

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        MentionConfigService,
        { provide: GlobalConfigService, useValue: { shortSyntax$: of(ALL_ENABLED) } },
        { provide: TagService, useValue: { tagsNoMyDayAndNoListSorted$: of([]) } },
        {
          provide: ProjectService,
          useValue: {
            listSorted$: of([
              { id: 'p1', title: 'Hidden', isHiddenFromMenu: true } as Project,
            ]),
          },
        },
      ],
    });
    service = TestBed.inject(MentionConfigService);
  });

  // isHiddenFromMenu only hides from the sidebar; +project suggestions keep it (#11190)
  it('offers projects hidden from the menu as project suggestions', async () => {
    const cfg = await firstValueFrom(service.mentionConfig$);
    expect(titlesFor(cfg, '+')).toContain('Hidden');
  });

  it('offers no recurrence phrases', async () => {
    const cfg = await firstValueFrom(service.mentionConfig$);

    for (const phrase of REPEAT_SUGGESTIONS) {
      expect(titlesFor(cfg, '@')).not.toContain(phrase);
      expect(titlesFor(cfg, '!')).not.toContain(phrase);
    }
  });

  it('offers to unschedule for a due date only', async () => {
    const cfg = await firstValueFrom(service.mentionConfig$);

    expect(titlesFor(cfg, '@')).toContain(UNSCHEDULE_PHRASE);
    expect(titlesFor(cfg, '!')).not.toContain(UNSCHEDULE_PHRASE);
  });

  // Picking a suggestion only inserts its text; if the parser does not
  // understand it, the text stays in the title and nothing is scheduled.
  it('offers only suggestions that are parsed', async () => {
    const cfg = await firstValueFrom(service.mentionConfig$);
    for (const triggerChar of ['@', '!'] as const) {
      for (const phrase of titlesFor(cfg, triggerChar)) {
        const r = await shortSyntax(
          { title: `Task ${triggerChar}${phrase}`, tagIds: [] },
          ALL_ENABLED,
          [],
          [],
          NOW,
          undefined,
          undefined,
          undefined,
          getDbDateStr(NOW),
        );
        const changes = r?.taskChanges;
        const label = `${triggerChar}${phrase}`;
        expect(changes?.title).withContext(label).toBe('Task');

        const isDue = triggerChar === '@';
        if (isDue && phrase === UNSCHEDULE_PHRASE) {
          expect(changes?.dueWithTime).toBeNull();
          continue;
        }
        const withTime = isDue ? changes?.dueWithTime : changes?.deadlineWithTime;
        const day =
          typeof withTime === 'number'
            ? getDbDateStr(new Date(withTime))
            : isDue
              ? changes?.dueDay
              : changes?.deadlineDay;
        expect(day).withContext(label).toBeTruthy();
        expect(day! >= TODAY_STR)
          .withContext(`${label} resolves to ${day}, before today`)
          .toBeTrue();
      }
    }
  });
});
