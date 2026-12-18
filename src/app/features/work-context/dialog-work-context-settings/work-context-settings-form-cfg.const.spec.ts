import { FormlyFieldConfig } from '@ngx-formly/core';
import { T } from '../../../t.const';
import { buildWorkContextSettingsFormCfg } from './work-context-settings-form-cfg.const';
import { FormlyAppearanceRowComponent } from './formly-appearance-row.component';

const allKeys = (fields: FormlyFieldConfig[] | undefined): string[] =>
  (fields ?? []).flatMap((f) => [
    ...(f.key ? [String(f.key)] : []),
    ...allKeys(f.fieldGroup),
  ]);

const advancedColors = (fields: FormlyFieldConfig[]): FormlyFieldConfig | undefined =>
  fields.find((f) => f.key === 'theme')?.fieldGroup?.[0];

describe('buildWorkContextSettingsFormCfg', () => {
  [true, false].forEach((isProject) => {
    describe(`isProject: ${isProject}`, () => {
      it('should leave color and background to the Appearance picker', () => {
        const keys = allKeys(buildWorkContextSettingsFormCfg(isProject, () => {}));

        [
          'color',
          'primary',
          'backgroundImageDark',
          'backgroundImageLight',
          'backgroundOverlayOpacity',
          'backgroundImageBlur',
        ].forEach((key) => expect(keys).not.toContain(key));
      });

      it('should open the picker from the Appearance row', () => {
        const openAppearance = jasmine.createSpy('openAppearance');
        const row = buildWorkContextSettingsFormCfg(isProject, openAppearance).find(
          (f) => f.type === FormlyAppearanceRowComponent,
        );

        row?.props?.['onClick']();

        expect(openAppearance).toHaveBeenCalledTimes(1);
      });

      it('should collapse the remaining theme options under Advanced colors', () => {
        const advanced = advancedColors(
          buildWorkContextSettingsFormCfg(isProject, () => {}),
        );

        expect(advanced?.type).toBe('collapsible');
        expect(advanced?.props?.label).toBe(T.F.PROJECT.FORM_THEME.ADVANCED_COLORS);
        expect(allKeys(advanced?.fieldGroup)).toEqual([
          'accent',
          'warn',
          'isAutoContrast',
          'huePrimary',
          'hueAccent',
          'hueWarn',
          'isDisableBackgroundTint',
        ]);
      });

      // #12306: `.formly-row` only lays out side by side from 600px up, which
      // stacked the 36px color swatches one per line on phones.
      it('should keep the color swatches in one row on phones', () => {
        const colorRow = advancedColors(
          buildWorkContextSettingsFormCfg(isProject, () => {}),
        )?.fieldGroup?.[0];

        expect(colorRow?.fieldGroupClassName).toBe('formly-row-always');
      });
    });
  });
});
