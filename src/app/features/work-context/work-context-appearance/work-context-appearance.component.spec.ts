import { signal, WritableSignal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MAT_DIALOG_DATA, MatDialog, MatDialogRef } from '@angular/material/dialog';
import { provideTranslateService } from '@ngx-translate/core';
import { BehaviorSubject } from 'rxjs';
import { WorkContextAppearanceComponent } from './work-context-appearance.component';
import { ProjectService } from '../../project/project.service';
import { TagService } from '../../tag/tag.service';
import { BackgroundImageSourceService } from '../../../core/theme/background-image-source.service';
import { GlobalThemeService } from '../../../core/theme/global-theme.service';
import { DEFAULT_PROJECT } from '../../project/project.const';
import { DEFAULT_TAG } from '../../tag/tag.const';
import { Project } from '../../project/project.model';
import { Tag } from '../../tag/tag.model';
import { WorkContextThemeCfg } from '../work-context.model';
import { DEFAULT_TAG_COLOR } from '../work-context.const';

const waitFor = async (condition: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('WorkContextAppearanceComponent', () => {
  let fixture: ComponentFixture<WorkContextAppearanceComponent>;
  let component: WorkContextAppearanceComponent;
  let projectService: jasmine.SpyObj<ProjectService>;
  let tagService: jasmine.SpyObj<TagService>;
  let imageSource: jasmine.SpyObj<BackgroundImageSourceService>;
  let entity$: BehaviorSubject<Project | Tag>;

  // The store is mocked: write the update back so the picker sees it, like NgRx.
  const setup = (entity: Project | Tag, isProject: boolean): void => {
    entity$ = new BehaviorSubject(entity);
    projectService = jasmine.createSpyObj<ProjectService>('ProjectService', [
      'getByIdLive$',
      'update',
    ]);
    projectService.getByIdLive$.and.returnValue(entity$ as BehaviorSubject<Project>);
    projectService.update.and.callFake((_id, changes) =>
      entity$.next({ ...entity$.value, ...changes } as Project),
    );
    tagService = jasmine.createSpyObj<TagService>('TagService', [
      'getTagById$',
      'updateTag',
    ]);
    tagService.getTagById$.and.returnValue(entity$ as BehaviorSubject<Tag>);
    tagService.updateTag.and.callFake((_id, changes) =>
      entity$.next({ ...entity$.value, ...changes } as Tag),
    );
    imageSource = jasmine.createSpyObj<BackgroundImageSourceService>(
      'BackgroundImageSourceService',
      ['isUnsplashAvailable', 'pickFromComputer', 'importFile', 'pickFromUnsplash'],
      { isPickerBusy: signal(false) },
    );
    imageSource.isUnsplashAvailable.and.returnValue(false);

    TestBed.configureTestingModule({
      imports: [WorkContextAppearanceComponent],
      providers: [
        provideTranslateService(),
        { provide: MAT_DIALOG_DATA, useValue: { contextId: entity.id, isProject } },
        {
          provide: MatDialogRef,
          useValue: jasmine.createSpyObj('MatDialogRef', ['close']),
        },
        { provide: MatDialog, useValue: jasmine.createSpyObj('MatDialog', ['open']) },
        { provide: ProjectService, useValue: projectService },
        { provide: TagService, useValue: tagService },
        { provide: BackgroundImageSourceService, useValue: imageSource },
        { provide: GlobalThemeService, useValue: { isDarkTheme: signal(false) } },
      ],
    });
    fixture = TestBed.createComponent(WorkContextAppearanceComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  };

  const project = (theme: Partial<WorkContextThemeCfg> = {}): Project =>
    ({
      ...DEFAULT_PROJECT,
      id: 'p1',
      title: 'P',
      theme: { ...DEFAULT_PROJECT.theme, ...theme },
    }) as Project;
  const writtenTheme = (): WorkContextThemeCfg =>
    projectService.update.calls.mostRecent().args[1].theme as WorkContextThemeCfg;

  it('should write a picked color as one update with the full theme and no snack', () => {
    setup(project(), true);

    component.selectColor('#ff0000');

    expect(projectService.update).toHaveBeenCalledOnceWith(
      'p1',
      { theme: { ...DEFAULT_PROJECT.theme, primary: '#ff0000' } },
      true,
    );
  });

  it('should write a tag color to both the tag and its theme, with no snack', () => {
    setup({ ...DEFAULT_TAG, id: 't1', color: '#111111' } as Tag, false);

    component.selectColor('#ff0000');

    expect(tagService.updateTag).toHaveBeenCalledOnceWith(
      't1',
      {
        theme: { ...DEFAULT_TAG.theme, primary: '#ff0000' },
        color: '#ff0000',
      },
      true,
    );
  });

  it("should show a tag's own color while its theme keeps the default", () => {
    setup(
      {
        ...DEFAULT_TAG,
        id: 't1',
        color: '#123456',
        theme: { ...DEFAULT_TAG.theme, primary: DEFAULT_TAG_COLOR },
      } as Tag,
      false,
    );

    expect(component.color()).toBe('#123456');
  });

  it('should restore the opening state on Reset', () => {
    const tag = { ...DEFAULT_TAG, id: 't1', color: undefined } as Tag;
    setup(tag, false);
    component.selectColor('#ff0000');
    expect(component.hasEdited()).toBe(true);

    component.reset();

    expect(tagService.updateTag.calls.mostRecent().args).toEqual([
      't1',
      { theme: DEFAULT_TAG.theme, color: null },
      true,
    ]);
    expect(component.hasEdited()).toBe(false);
  });

  it('should put a new photo in both modes, or only dark mode once split', async () => {
    setup(project(), true);
    imageSource.pickFromUnsplash.and.resolveTo('https://example.com/a.jpg');

    await component.pickFromUnsplash();
    expect(writtenTheme().backgroundImageLight).toBe('https://example.com/a.jpg');
    expect(writtenTheme().backgroundImageDark).toBe('https://example.com/a.jpg');

    component.editImageFor('dark');
    imageSource.pickFromUnsplash.and.resolveTo('https://example.com/b.jpg');
    await component.pickFromUnsplash();
    expect(writtenTheme().backgroundImageLight).toBe('https://example.com/a.jpg');
    expect(writtenTheme().backgroundImageDark).toBe('https://example.com/b.jpg');
  });

  it('should open in split mode when the modes have different photos', () => {
    setup(
      project({
        backgroundImageLight: 'https://example.com/a.jpg',
        backgroundImageDark: null,
      }),
      true,
    );

    expect(component.imageTarget()).toBe('light');
  });

  it('should restore one photo for both modes when Reset undoes a split', async () => {
    setup(project(), true);
    imageSource.pickFromUnsplash.and.resolveTo('https://example.com/a.jpg');
    component.editImageFor('dark');
    await component.pickFromUnsplash();

    component.reset();

    expect(component.imageTarget()).toBe('both');
  });

  it('should offer one photo for both modes after removing the split photos', () => {
    setup(project(), true);
    component.editImageFor('dark');
    fixture.detectChanges();

    const labels = Array.from(
      fixture.nativeElement.querySelectorAll('button.mode-link') as NodeListOf<Element>,
    ).map((b) => b.textContent?.trim());
    expect(labels).toEqual(['F.PROJECT.FORM_THEME.BTN_SAME_IMAGE']);
  });

  it('should leave the theme alone when a pick is cancelled', async () => {
    setup(project(), true);
    imageSource.pickFromUnsplash.and.resolveTo(null);

    await component.pickFromUnsplash();

    expect(projectService.update).not.toHaveBeenCalled();
  });

  it('should flag a device photo that this device does not have', async () => {
    setup(
      project({
        backgroundImageLight: 'image:not-here',
        backgroundImageDark: 'image:not-here',
      }),
      true,
    );

    await waitFor(() => component.isImageMissing());

    expect(component.isImageMissing()).toBe(true);
    expect(component.previewUrl()).toBeNull();
  });

  it('should not blame another device for an unreadable legacy file:// photo', async () => {
    setup(
      project({
        backgroundImageLight: 'file:///gone.jpg',
        backgroundImageDark: 'file:///gone.jpg',
      }),
      true,
    );
    TestBed.tick();
    await new Promise((resolve) => setTimeout(resolve));

    expect(component.isImageMissing()).toBe(false);
  });

  it('should block every photo source while an upload is still saving', () => {
    setup(project(), true);
    (imageSource.isPickerBusy as WritableSignal<boolean>).set(true);
    fixture.detectChanges();

    const buttons: HTMLButtonElement[] = Array.from(
      fixture.nativeElement.querySelectorAll('.sources button'),
    );
    expect(buttons.length).toBeGreaterThan(1);
    expect(buttons.every((b) => b.disabled)).toBe(true);
  });

  it('should skip a slider value that did not change', () => {
    setup(project({ backgroundImageLight: 'https://example.com/a.jpg' }), true);

    component.setDim(50);
    component.setDim(50);

    expect(projectService.update).toHaveBeenCalledTimes(1);
    expect(writtenTheme().backgroundOverlayOpacity).toBe(50);
  });
});
