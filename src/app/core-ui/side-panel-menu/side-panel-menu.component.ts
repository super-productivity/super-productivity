import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { MatMenu, MatMenuItem } from '@angular/material/menu';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import { KeyboardConfig } from '@sp/keyboard-config';
import { T } from '../../t.const';
import { PluginIconComponent } from '../../plugins/ui/plugin-icon/plugin-icon.component';
import { SidePanelEntriesService } from './side-panel-entries.service';

/**
 * The menu listing every right panel, shared by the desktop header and the
 * phone bottom nav. Each host owns its trigger and binds it to `menu()`, so
 * the trigger can keep that surface's own look.
 */
@Component({
  selector: 'side-panel-menu',
  exportAs: 'sidePanelMenu',
  standalone: true,
  imports: [MatMenu, MatMenuItem, MatIcon, TranslatePipe, PluginIconComponent],
  template: `
    <mat-menu
      class="side-panel-menu"
      [ariaLabel]="T.MH.SIDE_PANEL_MENU | translate"
    >
      @for (button of panels.pluginButtons(); track button.pluginId) {
        <button
          mat-menu-item
          role="menuitemcheckbox"
          [attr.aria-checked]="panels.activePluginButton()?.pluginId === button.pluginId"
          (click)="panels.togglePlugin(button)"
        >
          <plugin-icon
            matMenuItemIcon
            [pluginId]="button.pluginId"
            [fallbackIcon]="button.icon || 'extension'"
          ></plugin-icon>
          <span>{{ button.label }}</span>
        </button>
      }

      @if (panels.isScheduleDayPanelEnabled()) {
        <button
          mat-menu-item
          role="menuitemcheckbox"
          class="e2e-toggle-schedule-day-panel"
          [attr.aria-checked]="panels.isShowScheduleDayPanel()"
          (click)="panels.toggleScheduleDayPanel()"
        >
          <mat-icon>schedule</mat-icon>
          <span>{{ T.BN.SHOW_SCHEDULE | translate }}</span>
        </button>
      }

      @if (panels.isIssuesPanelEnabled()) {
        <button
          mat-menu-item
          role="menuitemcheckbox"
          class="e2e-toggle-issue-provider-panel"
          [attr.aria-checked]="panels.isShowIssuePanel()"
          (click)="panels.toggleIssuePanel()"
        >
          <mat-icon>webhook</mat-icon>
          <span>{{ T.BN.SHOW_ISSUE_PANEL | translate }}</span>
          <span class="key-i">{{ kb()?.toggleIssuePanel }}</span>
        </button>
      }

      @if (panels.isProjectNotesEnabled()) {
        <button
          mat-menu-item
          role="menuitemcheckbox"
          class="e2e-toggle-notes-btn"
          [attr.aria-checked]="panels.isShowNotes()"
          (click)="panels.toggleNotes()"
        >
          <mat-icon>comment</mat-icon>
          <span>{{ T.BN.SHOW_NOTES | translate }}</span>
          <span class="key-i">{{ kb()?.openProjectNotes }}</span>
        </button>
      }
    </mat-menu>
  `,
  styleUrl: './side-panel-menu.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SidePanelMenuComponent {
  readonly T = T;
  readonly panels = inject(SidePanelEntriesService);

  /** Shortcut hints next to the items; left unset on phones. */
  readonly kb = input<KeyboardConfig | null>(null);

  readonly menu = viewChild.required(MatMenu);
}
