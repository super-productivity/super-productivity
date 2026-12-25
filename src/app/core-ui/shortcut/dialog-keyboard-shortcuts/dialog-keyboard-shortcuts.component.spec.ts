import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { DialogKeyboardShortcutsComponent } from './dialog-keyboard-shortcuts.component';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { PluginShortcutCfg } from '../../../plugins/plugin-api.model';
import { T } from '../../../t.const';
import { FIXED_SHORTCUTS } from './fixed-shortcuts.const';
import { DEFAULT_GLOBAL_CONFIG } from '../../../features/config/default-global-config.const';

describe('DialogKeyboardShortcutsComponent', () => {
  const setup = (
    keyboard: Record<string, string | null>,
    shortcuts: PluginShortcutCfg[] = [],
  ): DialogKeyboardShortcutsComponent => {
    TestBed.configureTestingModule({
      providers: [
        { provide: GlobalConfigService, useValue: { cfg: signal({ keyboard }) } },
        { provide: PluginBridgeService, useValue: { shortcuts: signal(shortcuts) } },
      ],
    });
    return TestBed.runInInjectionContext(() => new DialogKeyboardShortcutsComponent());
  };

  it('should use the h3 heading for the task section and skip the info paragraph', () => {
    const rows = setup({ taskEditTitle: 'Enter' }).configurableRows();

    expect(rows).toEqual([
      { heading: T.GCF.KEYBOARD.TASK_SHORTCUTS },
      { label: T.GCF.KEYBOARD.TASK_EDIT_TITLE, combo: 'Enter' },
    ]);
  });

  it('should include the showHelp shortcut', () => {
    const rows = setup({ showHelp: '?' }).configurableRows();

    expect(rows).toContain({ label: T.GCF.KEYBOARD.SHOW_HELP, combo: '?' });
  });

  it('should include registered plugin shortcuts', () => {
    const pluginKey = 'plugin_my-plugin:doIt';
    const rows = setup({ [pluginKey]: 'Ctrl+P' }, [
      { pluginId: 'my-plugin', id: 'doIt', label: 'Do it', onExec: () => undefined },
    ]).configurableRows();

    expect(rows).toEqual([
      { heading: T.GCF.KEYBOARD.PLUGIN_SHORTCUTS },
      { label: 'Do it (my-plugin)', combo: 'Ctrl+P' },
    ]);
  });

  describe('fixed shortcuts', () => {
    it('should append the fixed group after the configurable rows', () => {
      const rows = setup({ taskEditTitle: 'Enter' }).rows();

      expect(rows[0]).toEqual({ heading: T.GCF.KEYBOARD.TASK_SHORTCUTS });
      const headingIdx = rows.findIndex(
        (r) => r.heading === T.GCF.KEYBOARD.FIXED_SHORTCUTS,
      );
      expect(headingIdx).toBe(2);
      expect(rows.slice(headingIdx + 1).length).toBe(FIXED_SHORTCUTS.length);
    });

    it('should still show the fixed group when no shortcuts are configured', () => {
      const rows = setup({}).rows();

      expect(rows[0]).toEqual({ heading: T.GCF.KEYBOARD.FIXED_SHORTCUTS });
      expect(rows.length).toBe(FIXED_SHORTCUTS.length + 1);
    });

    it('should have a label and a combo for every fixed shortcut', () => {
      for (const { labelKey, combo } of FIXED_SHORTCUTS) {
        expect(labelKey).toBeTruthy();
        expect(combo).toBeTruthy();
      }
    });

    it('should not repeat a single-key combo that is configurable by default', () => {
      const defaults = Object.values(DEFAULT_GLOBAL_CONFIG.keyboard).filter(
        (v): v is string => typeof v === 'string' && !!v,
      );
      for (const { combo } of FIXED_SHORTCUTS) {
        for (const part of combo.split(' / ')) {
          expect(defaults).not.toContain(part);
        }
      }
    });
  });
});
