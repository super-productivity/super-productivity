import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { MAT_DIALOG_DATA, MatDialogRef } from '@angular/material/dialog';
import {
  DialogWorkContextSettingsComponent,
  WorkContextSettingsDialogData,
} from './dialog-work-context-settings.component';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { SnackService } from '../../../core/snack/snack.service';
import { DEFAULT_PROJECT } from '../../project/project.const';
import { DEFAULT_TAG, TODAY_TAG } from '../../tag/tag.const';
import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { WorkContextThemeCfg } from '../work-context.model';
import { WorkContextAppearanceService } from '../work-context-appearance/work-context-appearance.service';

describe('DialogWorkContextSettingsComponent', () => {
  let projectService: jasmine.SpyObj<ProjectService>;
  let tagService: jasmine.SpyObj<TagService>;
  let appearanceService: jasmine.SpyObj<WorkContextAppearanceService>;

  const setup = (
    data: WorkContextSettingsDialogData,
  ): DialogWorkContextSettingsComponent => {
    projectService = jasmine.createSpyObj<ProjectService>('ProjectService', [
      'update',
      'getByIdOnce$',
    ]);
    tagService = jasmine.createSpyObj<TagService>('TagService', [
      'updateTag',
      'getTagById$',
    ]);
    appearanceService = jasmine.createSpyObj<WorkContextAppearanceService>(
      'WorkContextAppearanceService',
      { open: Promise.resolve() },
    );
    TestBed.configureTestingModule({
      providers: [
        { provide: MAT_DIALOG_DATA, useValue: data },
        { provide: ProjectService, useValue: projectService },
        { provide: TagService, useValue: tagService },
        { provide: WorkContextAppearanceService, useValue: appearanceService },
        {
          provide: ChangeDetectorRef,
          useValue: jasmine.createSpyObj('ChangeDetectorRef', ['markForCheck']),
        },
        {
          provide: SnackService,
          useValue: jasmine.createSpyObj('SnackService', ['open']),
        },
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close']),
        },
      ],
    });
    return TestBed.runInInjectionContext(() => new DialogWorkContextSettingsComponent());
  };

  it('should write the default theme when cancelling on a project without one', () => {
    const entity = {
      ...DEFAULT_PROJECT,
      id: 'p1',
      theme: undefined,
    } as unknown as Project;

    setup({ isProject: true, entity }).cancelEdit();

    expect(projectService.update).toHaveBeenCalledWith(
      'p1',
      jasmine.objectContaining({ theme: DEFAULT_PROJECT.theme }),
      true,
    );
  });

  it('should write the TODAY theme when renaming the TODAY tag without one', () => {
    const entity = { ...TODAY_TAG, theme: undefined } as unknown as Tag;
    const dialog = setup({ isProject: false, entity });

    dialog.onModelChange({ ...dialog.entityData, title: 'Renamed' });

    expect(tagService.updateTag).toHaveBeenCalledWith(
      'TODAY',
      jasmine.objectContaining({ theme: TODAY_TAG.theme }),
      true,
    );
  });

  it('should write an empty theme back as the default theme on cancel', () => {
    const entity = { ...DEFAULT_PROJECT, id: 'p1', theme: {} } as unknown as Project;

    setup({ isProject: true, entity }).cancelEdit();

    expect(projectService.update).toHaveBeenCalledWith(
      'p1',
      jasmine.objectContaining({ theme: DEFAULT_PROJECT.theme }),
      true,
    );
  });

  it('should write a theme holding only undefined values back as the default on cancel', () => {
    // Older versions of this dialog stored this for a theme-less tag without a
    // color; sync JSON drops it to `{}`.
    const entity = {
      ...DEFAULT_TAG,
      id: 't1',
      color: undefined,
      theme: { primary: undefined },
    } as unknown as Tag;

    setup({ isProject: false, entity }).cancelEdit();

    expect(tagService.updateTag).toHaveBeenCalledWith(
      't1',
      jasmine.objectContaining({ theme: DEFAULT_TAG.theme }),
      true,
    );
  });

  it('should write a partial theme back unchanged on cancel', () => {
    // Legacy TODAY theme from before `isDisableBackgroundTint` existed: merging
    // TODAY's default into it would switch the background tint off.
    const legacyTheme: WorkContextThemeCfg = {
      isAutoContrast: true,
      primary: TODAY_TAG.theme.primary,
      huePrimary: '400',
    };
    const entity = { ...TODAY_TAG, theme: legacyTheme } as unknown as Tag;

    setup({ isProject: false, entity }).cancelEdit();

    const written = tagService.updateTag.calls.mostRecent().args[1].theme;
    expect(written).toEqual(legacyTheme);
    expect(written).not.toEqual(
      jasmine.objectContaining({ isDisableBackgroundTint: true }),
    );
  });

  it('should keep a coloured tag without a theme following its color when renaming', () => {
    const entity = {
      ...DEFAULT_TAG,
      id: 't1',
      color: '#123456',
      theme: undefined,
    } as unknown as Tag;
    const dialog = setup({ isProject: false, entity });

    dialog.onModelChange({ ...dialog.entityData, title: 'Renamed' });

    expect(tagService.updateTag).toHaveBeenCalledWith(
      't1',
      jasmine.objectContaining({ theme: DEFAULT_TAG.theme }),
      true,
    );
  });

  describe('after the Appearance picker closes', () => {
    const pickerTheme: WorkContextThemeCfg = {
      ...DEFAULT_PROJECT.theme,
      primary: '#00ff00',
      backgroundImageLight: 'https://example.com/a.jpg',
    };

    const openPickerOnProject = async (): Promise<DialogWorkContextSettingsComponent> => {
      const entity = { ...DEFAULT_PROJECT, id: 'p1', title: 'P' } as Project;
      const dialog = setup({ isProject: true, entity });
      projectService.getByIdOnce$.and.returnValue(
        of({ ...entity, theme: { ...pickerTheme } }),
      );
      await dialog.openAppearance();
      return dialog;
    };

    it('should not write the old theme back on a later edit', async () => {
      const dialog = await openPickerOnProject();

      dialog.onModelChange({ ...dialog.entityData, title: 'Renamed' });

      expect(appearanceService.open).toHaveBeenCalledWith({
        contextId: 'p1',
        isProject: true,
      });
      expect(projectService.update).toHaveBeenCalledWith(
        'p1',
        jasmine.objectContaining({ title: 'Renamed', theme: pickerTheme }),
        true,
      );
    });

    // Formly writes field edits into model.theme in place; store state is frozen.
    const editAccentInPlace = (theme: unknown): void => {
      (theme as { accent: string }).accent = '#123456';
    };

    it('should edit a copy of the stored theme', async () => {
      const storedTheme = Object.freeze({ ...pickerTheme });
      const entity = { ...DEFAULT_PROJECT, id: 'p1', title: 'P' } as Project;
      const dialog = setup({ isProject: true, entity });
      projectService.getByIdOnce$.and.returnValue(of({ ...entity, theme: storedTheme }));
      await dialog.openAppearance();

      expect(() => editAccentInPlace(dialog.entityData.theme)).not.toThrow();
      expect(storedTheme.accent).toBe(pickerTheme.accent);
    });

    it('should still revert an Advanced color edit on cancel', async () => {
      const dialog = await openPickerOnProject();
      editAccentInPlace(dialog.entityData.theme);
      dialog.onModelChange(dialog.entityData);

      dialog.cancelEdit();

      expect(projectService.update.calls.mostRecent().args).toEqual([
        'p1',
        jasmine.objectContaining({
          theme: jasmine.objectContaining({ primary: '#00ff00', accent: '#ff4081' }),
        }),
        true,
      ]);
    });

    it('should keep the picker result on cancel', async () => {
      const dialog = await openPickerOnProject();

      dialog.cancelEdit();

      expect(projectService.update).toHaveBeenCalledWith(
        'p1',
        jasmine.objectContaining({ theme: pickerTheme }),
        true,
      );
    });
  });
});
