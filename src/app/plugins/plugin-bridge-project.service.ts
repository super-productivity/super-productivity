import { inject, Injectable } from '@angular/core';
import { TranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { ProjectFolderMove, ProjectTreeNode } from '@super-productivity/plugin-api';
import { ProjectService } from '../features/project/project.service';
import { INBOX_PROJECT } from '../features/project/project.const';
import { PluginLog } from '../core/log';
import { T } from '../t.const';
import { pluginAssert } from './plugin-bridge-asserts';
import { PluginProjectTreeService } from './plugin-project-tree.service';

// A type literal, not an interface: the iframe bridge indexes bound methods
// as Record<string, unknown>, which interfaces are not assignable to.
export type PluginProjectBoundMethods = {
  deleteProject: (projectId: string) => Promise<void>;
  getProjectTree: () => Promise<ProjectTreeNode[]>;
  moveProjectsToFolders: (moves: ProjectFolderMove[]) => Promise<void>;
};

/**
 * Plugin API methods that act on existing projects beyond a plain field update.
 * Split from PluginBridgeService, which is at its size cap.
 */
@Injectable({ providedIn: 'root' })
export class PluginBridgeProjectService {
  private _projectService = inject(ProjectService);
  private _translateService = inject(TranslateService);
  private _projectTree = inject(PluginProjectTreeService);

  // `permissions` is bound here rather than checked in PluginAPI: iframe plugins
  // reach the bridge through plugin-iframe.util's boundMethods lookup.
  createBoundMethods(permissions?: string[]): PluginProjectBoundMethods {
    return {
      deleteProject: (projectId) => this.deleteProject(projectId, permissions),
      getProjectTree: () => this._projectTree.getProjectTree(),
      moveProjectsToFolders: (moves) => this._projectTree.moveProjectsToFolders(moves),
    };
  }

  /**
   * Delete a project and the tasks it contains
   */
  async deleteProject(projectId: string, permissions?: string[]): Promise<void> {
    pluginAssert.string(projectId);

    // Deleting a project is the only irreversible operation in the plugin API — the
    // cascade takes the backlog, subtasks and notes with it, there is no
    // restoreDeletedProject counterpart, and PROJECT_DELETE_WINS_MARKER carries it to
    // every device. Declaring the capability is install-time disclosure, not
    // containment, but it is worth having on this method.
    if (!(permissions ?? []).includes('deleteProject')) {
      throw new Error(
        '[PluginBridge] PluginAPI.deleteProject is blocked: this plugin does not declare the "deleteProject" permission. Add "deleteProject" to the manifest "permissions".',
      );
    }

    // The Inbox is the fallback target for tasks that belong nowhere, so it is not
    // a project a caller may remove — the UI does not offer it either.
    if (projectId === INBOX_PROJECT.id) {
      throw new Error(this._translateService.instant(T.PLUGINS.CANNOT_DELETE_INBOX));
    }

    const project = await firstValueFrom(this._projectService.getByIdOnce$(projectId));

    if (!project) {
      throw new Error(
        this._translateService.instant(T.PLUGINS.PROJECT_NOT_FOUND, {
          contextId: projectId,
        }),
      );
    }

    // Delegate to ProjectService so the cascade (tasks, backlog, subtasks, their
    // time-sync entries, note drafts and the defaultProjectId fallback) stays defined
    // in one place — the same path the UI's "Delete project" takes.
    await this._projectService.remove(project);

    PluginLog.log('PluginBridge: Project deleted successfully', { projectId });
  }
}
