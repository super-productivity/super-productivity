import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormGroup, ReactiveFormsModule } from '@angular/forms';
import { By } from '@angular/platform-browser';
import { FormlyFieldConfig, FormlyModule } from '@ngx-formly/core';
import { provideTranslateService } from '@ngx-translate/core';
import { Log } from '../../core/log';
import { FormlyBtnComponent } from './formly-btn.component';

@Component({
  imports: [ReactiveFormsModule, FormlyModule],
  template: `<formly-form
    [form]="form"
    [fields]="fields"
    [model]="model"
  ></formly-form>`,
})
class HostComponent {
  form = new FormGroup({});
  model: Record<string, unknown> = {};
  fields: FormlyFieldConfig[] = [];
}

describe('FormlyBtnComponent', () => {
  let fixture: ComponentFixture<HostComponent>;

  const mountWithAsyncClick = (
    resolvedValue: string,
    key?: string,
  ): ComponentFixture<HostComponent> => {
    fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.fields = [
      {
        ...(key ? { key } : {}),
        type: 'btn',
        templateOptions: {
          text: 'Pick folder',
          onClick: () => Promise.resolve(resolvedValue),
        },
      },
    ];
    fixture.detectChanges();
    return fixture;
  };

  beforeEach(async () => {
    Log.clearLogHistory();
    await TestBed.configureTestingModule({
      imports: [
        HostComponent,
        FormlyBtnComponent,
        FormlyModule.forRoot({
          types: [{ name: 'btn', component: FormlyBtnComponent, wrappers: [] }],
        }),
      ],
      providers: [provideTranslateService()],
    }).compileComponents();
  });

  afterEach(() => {
    Log.clearLogHistory();
  });

  it('does not write an async onClick result into exported logs', async () => {
    const pickedPath = 'D:\\Clients\\ACME\\sp-sync';
    mountWithAsyncClick(pickedPath);

    const btnComponent = fixture.debugElement.query(By.directive(FormlyBtnComponent))
      .componentInstance as FormlyBtnComponent;
    btnComponent.onClick();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(btnComponent.formControl.value).toBe(pickedPath);
    expect(fixture.componentInstance.form.dirty).toBeTrue();
    expect(Log.exportLogHistory()).not.toContain('ACME');
    expect(Log.exportLogHistoryAsText()).not.toContain('ACME');
  });

  it('does not write an Android SAF tree URI into exported logs', async () => {
    const safUri =
      'content://com.android.externalstorage.documents/tree/primary%3AACME%2Fsp-sync';
    mountWithAsyncClick(safUri, 'safFolderUri');

    const btnComponent = fixture.debugElement.query(By.directive(FormlyBtnComponent))
      .componentInstance as FormlyBtnComponent;
    btnComponent.onClick();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.componentInstance.form.value).toEqual({ safFolderUri: safUri });
    expect(fixture.componentInstance.form.dirty).toBeTrue();
    expect(Log.exportLogHistory()).not.toContain('ACME');
    expect(Log.exportLogHistoryAsText()).not.toContain('ACME');
  });
});
