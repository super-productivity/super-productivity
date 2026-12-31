import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { of } from 'rxjs';
import { ProjectTreeNode } from '@super-productivity/plugin-api';
import { PluginBridgeProjectService } from './plugin-bridge-project.service';
import { PluginProjectTreeService } from './plugin-project-tree.service';
import { ProjectService } from '../features/project/project.service';
import { INBOX_PROJECT } from '../features/project/project.const';
import { Project } from '../features/project/project.model';
import { T } from '../t.const';

describe('PluginBridgeProjectService', () => {
  let service: PluginBridgeProjectService;
  let projectServiceSpy: jasmine.SpyObj<ProjectService>;
  let projectTreeSpy: jasmine.SpyObj<PluginProjectTreeService>;

  const mockProject = { id: 'project-1', title: 'Work' } as Project;

  beforeEach(() => {
    projectServiceSpy = jasmine.createSpyObj('ProjectService', [
      'getByIdOnce$',
      'remove',
    ]);
    projectServiceSpy.getByIdOnce$.and.returnValue(of(mockProject));
    projectServiceSpy.remove.and.resolveTo();

    projectTreeSpy = jasmine.createSpyObj('PluginProjectTreeService', [
      'getProjectTree',
      'moveProjectsToFolders',
    ]);

    TestBed.configureTestingModule({
      providers: [
        { provide: ProjectService, useValue: projectServiceSpy },
        { provide: PluginProjectTreeService, useValue: projectTreeSpy },
        {
          provide: TranslateService,
          useValue: { instant: (key: string): string => key },
        },
      ],
    });

    service = TestBed.inject(PluginBridgeProjectService);
  });

  it('deletes via ProjectService so the cascade stays in one place', async () => {
    await service.deleteProject('project-1', ['deleteProject']);

    expect(projectServiceSpy.remove).toHaveBeenCalledOnceWith(mockProject);
  });

  it('refuses to delete the Inbox', async () => {
    await expectAsync(
      service.deleteProject(INBOX_PROJECT.id, ['deleteProject']),
    ).toBeRejectedWithError(T.PLUGINS.CANNOT_DELETE_INBOX);

    expect(projectServiceSpy.remove).not.toHaveBeenCalled();
  });

  it('throws for an unknown project instead of removing nothing silently', async () => {
    projectServiceSpy.getByIdOnce$.and.returnValue(of(undefined as unknown as Project));

    await expectAsync(
      service.deleteProject('does-not-exist', ['deleteProject']),
    ).toBeRejectedWithError(T.PLUGINS.PROJECT_NOT_FOUND);

    expect(projectServiceSpy.remove).not.toHaveBeenCalled();
  });

  it('rejects a plugin that does not declare the deleteProject permission', async () => {
    await expectAsync(service.deleteProject('project-1')).toBeRejectedWithError(
      /does not declare the "deleteProject" permission/,
    );

    expect(projectServiceSpy.remove).not.toHaveBeenCalled();
  });

  it('exposes the project tree methods to plugins as bound methods', async () => {
    const tree: ProjectTreeNode[] = [{ type: 'project', id: 'project-1' }];
    const moves = [{ projectId: 'project-1', folderId: 'folder-1' }];
    projectTreeSpy.getProjectTree.and.resolveTo(tree);
    projectTreeSpy.moveProjectsToFolders.and.resolveTo();

    const bound = service.createBoundMethods();
    await bound.moveProjectsToFolders(moves);

    expect(await bound.getProjectTree()).toEqual(tree);
    expect(projectTreeSpy.moveProjectsToFolders).toHaveBeenCalledOnceWith(moves);
  });
});
