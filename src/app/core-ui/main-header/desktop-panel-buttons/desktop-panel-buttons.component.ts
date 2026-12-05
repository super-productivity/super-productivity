import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatMenuTrigger } from '@angular/material/menu';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { KeyboardConfig } from '@sp/keyboard-config';
import { PluginSidePanelBtnCfg } from '../../../plugins/plugin-api.model';
import { PluginIconComponent } from '../../../plugins/ui/plugin-icon/plugin-icon.component';
import { SidePanelEntriesService } from '../../side-panel-menu/side-panel-entries.service';
import { SidePanelMenuComponent } from '../../side-panel-menu/side-panel-menu.component';

type OpenPanel =
  | { id: 'schedule' | 'issues' | 'notes'; icon: string }
  | { id: 'plugin'; plugin: PluginSidePanelBtnCfg };

/**
 * The right-panel toggles on desktop, as one button.
 *
 * The panels are mutually exclusive, so they are one control: with nothing
 * open the button lists them; with one open it shows that panel's icon and
 * closes it -- one click, as the per-panel toggles it replaced did. Switching
 * panels goes through closing, or through the panels' keyboard shortcuts.
 *
 * With a single panel enabled a menu would only add a click, so that panel's
 * own toggle is shown instead -- the same rule as the phone bottom nav.
 */
@Component({
  selector: 'desktop-panel-buttons',
  standalone: true,
  imports: [
    MatIconButton,
    MatIcon,
    MatMenuTrigger,
    MatTooltip,
    TranslatePipe,
    PluginIconComponent,
    SidePanelMenuComponent,
  ],
  template: `
    @if (panels.itemCount() === 1) {
      @if (panels.pluginButtons()[0]; as button) {
        <button
          class="panel-btn"
          [class.isActive]="panels.activePluginButton()?.pluginId === button.pluginId"
          (click)="panels.togglePlugin(button)"
          mat-icon-button
          [matTooltip]="button.label"
        >
          <plugin-icon
            [pluginId]="button.pluginId"
            [fallbackIcon]="button.icon || 'extension'"
          ></plugin-icon>
        </button>
      } @else if (panels.isScheduleDayPanelEnabled()) {
        <button
          class="panel-btn e2e-toggle-schedule-day-panel"
          [class.isActive]="panels.isShowScheduleDayPanel()"
          (click)="panels.toggleScheduleDayPanel()"
          mat-icon-button
          matTooltip="{{ T.MH.SCHEDULE | translate }}"
        >
          <mat-icon>schedule</mat-icon>
        </button>
      } @else if (panels.isIssuesPanelEnabled()) {
        <button
          class="panel-btn e2e-toggle-issue-provider-panel"
          [class.isActive]="panels.isShowIssuePanel()"
          (click)="panels.toggleIssuePanel()"
          mat-icon-button
          matTooltip="{{ T.MH.TOGGLE_SHOW_ISSUE_PANEL | translate }} {{
            kb()?.toggleIssuePanel ? '[' + kb()?.toggleIssuePanel + ']' : ''
          }}"
        >
          <mat-icon>webhook</mat-icon>
        </button>
      } @else if (panels.isProjectNotesEnabled()) {
        <button
          class="panel-btn e2e-toggle-notes-btn"
          [class.isActive]="panels.isShowNotes()"
          (click)="panels.toggleNotes()"
          mat-icon-button
          matTooltip="{{ T.MH.TOGGLE_SHOW_NOTES | translate }} {{
            kb()?.openProjectNotes ? '[' + kb()?.openProjectNotes + ']' : ''
          }}"
        >
          <mat-icon>comment</mat-icon>
        </button>
      }
    } @else if (panels.itemCount() > 1) {
      <!-- One button for both jobs, not two swapped by an @if: a swap would
           destroy the element the menu hands focus back to on close. With a
           panel open the trigger gets no menu (a no-op for it), so the click
           handler alone acts and closes the panel. -->
      <button
        class="panel-btn e2e-side-panel-trigger"
        [class.isActive]="!!openPanel()"
        [attr.data-open-panel]="openPanel()?.id ?? null"
        [matMenuTriggerFor]="openPanel() ? null : panelMenu.menu()"
        (click)="closeOpenPanel()"
        [attr.aria-label]="tooltipKey() | translate"
        [matTooltip]="tooltipKey() | translate"
        mat-icon-button
      >
        @if (openPanel(); as open) {
          @if (open.id === 'plugin') {
            <plugin-icon
              [pluginId]="open.plugin.pluginId"
              [fallbackIcon]="open.plugin.icon || 'extension'"
            ></plugin-icon>
          } @else {
            <mat-icon>{{ open.icon }}</mat-icon>
          }
        } @else {
          <mat-icon>right_panel_open</mat-icon>
        }
      </button>
      <side-panel-menu
        #panelMenu="sidePanelMenu"
        [kb]="kb() ?? null"
      ></side-panel-menu>
    }
  `,
  styles: [
    `
      :host {
        display: contents;
      }

      .panel-btn {
        position: relative;
        transition: all var(--transition-duration-m) ease;
        overflow: visible !important;

        .mat-icon,
        plugin-icon {
          transition: transform var(--transition-duration-m) ease;
          display: block;
        }

        &.isActive {
          box-shadow: none;
          color: var(--brand);
          background-color: var(--state-selected);

          &::after {
            border-radius: 4px;
          }

          .mat-icon {
            transform: none;
          }
        }

        &:hover:not(.isActive) {
          background-color: var(--state-hover);
        }
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class DesktopPanelButtonsComponent {
  readonly T = T;
  readonly panels = inject(SidePanelEntriesService);

  readonly kb = input<KeyboardConfig | null>();

  /** The panel shown right now, among those this header offers. */
  readonly openPanel = computed<OpenPanel | null>(() => {
    const p = this.panels;
    const plugin = p.activePluginButton();
    if (plugin) {
      return { id: 'plugin', plugin };
    }
    if (p.isScheduleDayPanelEnabled() && p.isShowScheduleDayPanel()) {
      return { id: 'schedule', icon: 'schedule' };
    }
    if (p.isIssuesPanelEnabled() && p.isShowIssuePanel()) {
      return { id: 'issues', icon: 'webhook' };
    }
    if (p.isProjectNotesEnabled() && p.isShowNotes()) {
      return { id: 'notes', icon: 'comment' };
    }
    return null;
  });

  readonly tooltipKey = computed(() =>
    this.openPanel() ? T.G.CLOSE : T.MH.SIDE_PANEL_MENU,
  );

  /** Toggles the open panel off -- what clicking its own button used to do. */
  closeOpenPanel(): void {
    const open = this.openPanel();
    if (!open) {
      return;
    }
    switch (open.id) {
      case 'plugin':
        return this.panels.togglePlugin(open.plugin);
      case 'schedule':
        return this.panels.toggleScheduleDayPanel();
      case 'issues':
        return this.panels.toggleIssuePanel();
      case 'notes':
        return this.panels.toggleNotes();
    }
  }
}
