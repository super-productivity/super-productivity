import { EnvironmentProviders, Provider, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Store } from '@ngrx/store';
import { provideTranslateService } from '@ngx-translate/core';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { ShortSyntaxConfig } from '../../config/global-config.model';
import { GlobalConfigService } from '../../config/global-config.service';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { createProject } from '../../project/project.test-helper';
import { ProjectService } from '../../project/project.service';
import { Section } from '../../section/section.model';
import { Tag } from '../../tag/tag.model';
import { TagService } from '../../tag/tag.service';
import { WorkContextType } from '../../work-context/work-context.model';
import { AddTaskBarChoicesService } from './add-task-bar-choices.service';
import { AddTaskBarPanelService } from './add-task-bar-panel.service';
import { AddTaskBarParserService } from './add-task-bar-parser.service';
import { AddTaskBarStateService } from './add-task-bar-state.service';

/** A Friday morning, so there are times ahead today and weekdays ahead this week. */
export const ADD_TASK_BAR_TEST_NOW = new Date(2026, 9, 2, 10, 0, 0);

export const TEST_PROJECTS = [
  createProject({ id: 'INBOX_PROJECT', title: 'Inbox' }),
  createProject({ id: 'WORK', title: 'Work' }),
  createProject({ id: 'OPEN_SOURCE', title: 'Open Source' }),
];
export const TEST_TAGS = [
  { id: 'CALLS', title: 'calls' },
  { id: 'DEEP', title: 'deep work' },
  { id: 'CPP', title: 'c++' },
] as Tag[];

const createSection = (id: string, contextId: string, title: string): Section => ({
  id,
  contextId,
  contextType: WorkContextType.PROJECT,
  title,
  taskIds: [],
});
export const TEST_SECTIONS = [
  createSection('HOME', 'INBOX_PROJECT', 'Home'),
  createSection('DESIGN', 'WORK', 'Design'),
  createSection('REVIEWS', 'WORK', 'Design Reviews'),
];

/** The add task bar's own services as they are, on a fake app. */
export const provideAddTaskBar = (
  shortSyntaxCfg: Partial<ShortSyntaxConfig> = {},
): (Provider | EnvironmentProviders)[] => [
  provideTranslateService(),
  AddTaskBarStateService,
  AddTaskBarParserService,
  AddTaskBarChoicesService,
  AddTaskBarPanelService,
  {
    provide: GlobalConfigService,
    useValue: {
      shortSyntax: signal<ShortSyntaxConfig>({
        isEnableTag: true,
        isEnableDue: true,
        isEnableDeadline: true,
        isEnableProject: true,
        ...shortSyntaxCfg,
      }),
      cfg: () => undefined,
    },
  },
  {
    provide: DateTimeFormatService,
    useValue: {
      currentLocale: signal('en-US'),
      textLocale: signal('en-US'),
      is24HourFormat: signal(false),
      formatTime: (date: number | Date) =>
        // Some browsers put a narrow no-break space before AM and PM
        new Date(date)
          .toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric' })
          .replace(/\s/, ' '),
    },
  },
  { provide: ProjectService, useValue: { listInTreeOrder: signal(TEST_PROJECTS) } },
  {
    provide: TagService,
    useValue: { tagsNoMyDayAndNoListInTreeOrder: signal(TEST_TAGS) },
  },
  {
    // The sections are all that the bar's services read from the store
    provide: Store,
    useFactory: () => {
      const sections = signal(TEST_SECTIONS);
      return { selectSignal: () => sections };
    },
  },
  {
    provide: MenuTreeService,
    useValue: {
      projectFolderMap: signal(new Map([['WORK', 'Office']])),
      tagFolderMap: signal(new Map()),
    },
  },
];

/** Types into the bar, up to the point where the syntax is parsed. */
export const typeInAddTaskBar = async (text: string): Promise<void> => {
  TestBed.inject(AddTaskBarStateService).updateInputTxt(text);
  TestBed.inject(AddTaskBarPanelService).onTextInput(text, text.length);
  await TestBed.inject(AddTaskBarParserService).parseAndUpdateText(
    text,
    TestBed.inject(GlobalConfigService).shortSyntax() ?? null,
    TEST_PROJECTS,
    TEST_TAGS,
    TEST_PROJECTS[0],
  );
};
