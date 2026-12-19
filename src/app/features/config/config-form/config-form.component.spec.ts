import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormlyModule } from '@ngx-formly/core';
import { FormlyMaterialModule } from '@ngx-formly/material';
import { FormlyMatToggleModule } from '@ngx-formly/material/toggle';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideTranslateService } from '@ngx-translate/core';
import { TestbedHarnessEnvironment } from '@angular/cdk/testing/testbed';
import { MatSelectHarness } from '@angular/material/select/testing';
import { ConfigFormComponent } from './config-form.component';
import { FormlySlideToggleComponent } from '../../../ui/formly-slide-toggle/formly-slide-toggle.component';

describe('ConfigFormComponent', () => {
  let fixture: ComponentFixture<ConfigFormComponent>;
  let saved: Record<string, unknown>[];

  const getToggles = (): HTMLButtonElement[] =>
    Array.from(fixture.nativeElement.querySelectorAll('button[role=switch]'));

  const settle = async (): Promise<void> => {
    fixture.detectChanges();
    await fixture.whenStable();
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [
        ConfigFormComponent,
        FormlyModule.forRoot({
          extras: { immutable: true },
          types: [{ name: 'slide-toggle', component: FormlySlideToggleComponent }],
        }),
        FormlyMaterialModule,
        FormlyMatToggleModule,
      ],
      providers: [provideTranslateService(), provideNoopAnimations()],
    }).compileComponents();
    fixture = TestBed.createComponent(ConfigFormComponent);
    fixture.componentRef.setInput('cfg', { isA: false, isB: false });
    fixture.componentRef.setInput('formCfg', [
      { key: 'isA', type: 'checkbox', templateOptions: { label: 'A' } },
      { key: 'isB', type: 'checkbox', templateOptions: { label: 'B' } },
    ]);
    fixture.componentRef.setInput('sectionKey', 'misc');
    saved = [];
    fixture.componentInstance.save.subscribe(({ config }) =>
      saved.push(config as Record<string, unknown>),
    );
    await settle();
  });

  it('keeps the focused field when the saved section comes back from the store (#8447)', async () => {
    const toggle = getToggles()[0];
    toggle.focus();
    toggle.click();
    await settle();

    // the store hands the section back as a fresh but equal object
    fixture.componentRef.setInput('cfg', { ...saved[0] });
    await settle();

    expect(toggle.isConnected).toBe(true);
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
  });

  it('keeps focus on a slide-toggle field when it is switched (#8447)', async () => {
    fixture.componentRef.setInput('formCfg', [
      { key: 'isA', type: 'slide-toggle', templateOptions: { label: 'A' } },
    ]);
    await settle();
    const toggle = getToggles()[0];
    toggle.focus();
    toggle.click();
    await settle();

    expect(document.activeElement).toBe(toggle);
    expect(saved[0]).toEqual({ isA: true, isB: false });
  });

  it('allows selecting and displays a null-valued System default option', async () => {
    fixture.componentRef.setInput('cfg', { lng: 'en' });
    fixture.componentRef.setInput('formCfg', [
      {
        key: 'lng',
        type: 'select',
        templateOptions: {
          label: 'Language',
          options: [
            { label: 'System default', value: null },
            { label: 'English', value: 'en' },
          ],
        },
      },
    ]);
    await settle();

    const select =
      await TestbedHarnessEnvironment.loader(fixture).getHarness(MatSelectHarness);
    await select.open();
    const systemDefault = await select.getOptions({ text: 'System default' });
    await systemDefault[0].click();
    await settle();

    expect(await select.getValueText()).toBe('System default');
    expect(saved[saved.length - 1]).toEqual({ lng: null });
  });

  describe('with a required text field', () => {
    let input: HTMLInputElement;

    // like InputTimeFormlyComponent, which sets its control on each keystroke
    const type = async (value: string): Promise<void> => {
      fixture.componentInstance.form.get('name')!.setValue(value);
      await settle();
    };

    beforeEach(async () => {
      fixture = TestBed.createComponent(ConfigFormComponent);
      fixture.componentRef.setInput('cfg', { name: 'a' });
      fixture.componentRef.setInput('formCfg', [
        { key: 'name', type: 'input', props: { label: 'Name', required: true } },
      ]);
      fixture.componentRef.setInput('sectionKey', 'misc');
      fixture.componentInstance.save.subscribe(({ config }) =>
        saved.push(config as Record<string, unknown>),
      );
      await settle();
      input = fixture.nativeElement.querySelector('input');
      input.focus();
      await type('ab');
    });

    it('keeps an unsaved invalid entry when the last save comes back late', async () => {
      // invalid, so not saved: the form now differs from the store
      await type('');

      fixture.componentRef.setInput('cfg', { ...saved[0] });
      await settle();

      expect(saved).toEqual([{ name: 'ab' }]);
      expect(input.isConnected).toBe(true);
      expect(document.activeElement).toBe(input);
      expect(input.value).toBe('');
    });

    it('shows a change elsewhere back to the last save', async () => {
      fixture.componentRef.setInput('cfg', { ...saved[0] });
      await settle();
      fixture.componentRef.setInput('cfg', { name: 'x' });
      await settle();

      fixture.componentRef.setInput('cfg', { name: 'ab' });
      await settle();

      expect(fixture.nativeElement.querySelector('input').value).toBe('ab');
    });
  });

  it('shows a section that changed elsewhere', async () => {
    getToggles()[0].click();
    await settle();
    fixture.componentRef.setInput('cfg', { ...saved[0] });
    await settle();

    fixture.componentRef.setInput('cfg', { isA: true, isB: true });
    await settle();

    expect(getToggles().map((t) => t.getAttribute('aria-checked'))).toEqual([
      'true',
      'true',
    ]);
  });
});
